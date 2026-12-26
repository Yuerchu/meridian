package cn.yuxiaoqiu.meridian.live

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import cn.yuxiaoqiu.meridian.R

/**
 * Owns Android 16 Live Updates (Promoted Ongoing Notifications) and the
 * companion non-interrupting approval / question banner.
 *
 * Design split:
 * - Slot 1 ([ID_AGENT_LIVE]): Ongoing promoted Live Update bound to
 *   [AgentForegroundService]. Styled with Yuerchu UI semantic palette colors
 *   (Blue500 active / Amber500 waiting) and the true Meridian meridian-ring
 *   monochrome vector mark. Tapping opens the translucent [QuickInteractActivity]
 *   overlay instead of pulling the user out of their current app into fullscreen
 *   Meridian.
 * - Slot 2 ([ID_APPROVAL_PROMPT]): Transient IMPORTANCE_HIGH Heads-up banner
 *   (only posted when [MainActivity] is backgrounded so it never duplicates the
 *   in-app Yuerchu notification stack). Routes cleanly across 3 interaction
 *   models:
 *   1. `question` (`ask_user`): inline `RemoteInput` direct reply for single
 *      free-form questions, quick choice buttons for <=2 short options, or
 *      translucent Yuerchu bottom-sheet overlay for multi-option / multi-question
 *      forms — NEVER offers Allow / YOLO buttons.
 *   2. `mode_transition` (`enter_plan` / `exit_plan`): plan-specific actions
 *      without YOLO / Auto-Review shortcuts.
 *   3. `tool_approval`: non-focus-stealing BroadcastReceiver actions (`允许`,
 *      optional `开启自动模式`/`YOLO模式`, `拒绝`) plus translucent overlay tap.
 */
object LiveUpdateManager {
  const val CHANNEL_LIVE = "meridian_agent_live"
  const val CHANNEL_APPROVAL = "meridian_agent_approval"
  const val CHANNEL_REPLY = "meridian_agent_reply"

  const val ID_AGENT_LIVE = 41001
  const val ID_APPROVAL_PROMPT = 41002
  const val ID_ASSISTANT_REPLY = 41003

  // Exact Yuerchu UI palette sRGB colors (matching YuerchuTokens.kt).
  private const val COLOR_YUERCHU_ACCENT = 0xFF2B7FFF.toInt() // Blue500
  private const val COLOR_YUERCHU_WARNING = 0xFFFE9A00.toInt() // Amber500
  private const val COLOR_YUERCHU_DANGER = 0xFFE7000B.toInt() // Red600

  @Volatile
  var extrasProvider: IslandExtrasProvider = NoOpIslandExtrasProvider

  @Volatile
  private var currentApprovalId: String? = null

  fun ensureChannels(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = context.getSystemService(NotificationManager::class.java) ?: return

    val liveChannel = NotificationChannel(
      CHANNEL_LIVE,
      "Meridian 实时动态",
      NotificationManager.IMPORTANCE_DEFAULT,
    ).apply {
      description = "在状态栏与灵动岛/超级岛实时展示助手思考与执行进度"
      setSound(null, null)
      enableVibration(false)
      setShowBadge(false)
      lockscreenVisibility = Notification.VISIBILITY_PRIVATE
    }

    val approvalChannel = NotificationChannel(
      CHANNEL_APPROVAL,
      "Meridian 交互与确认",
      NotificationManager.IMPORTANCE_HIGH,
    ).apply {
      description = "需要你回复或确认的工具调用提醒，支持不切屏直接响应"
      enableVibration(true)
      setShowBadge(true)
      lockscreenVisibility = Notification.VISIBILITY_PRIVATE
    }

    val replyChannel = NotificationChannel(
      CHANNEL_REPLY,
      "Meridian 助手回复",
      NotificationManager.IMPORTANCE_HIGH,
    ).apply {
      description = "离开 Meridian 前台时，以横幅与展开卡片展示助手的最终文字回复"
      setSound(null, null)
      enableVibration(false)
      setShowBadge(true)
      lockscreenVisibility = Notification.VISIBILITY_PRIVATE
    }

    nm.createNotificationChannel(liveChannel)
    nm.createNotificationChannel(approvalChannel)
    nm.createNotificationChannel(replyChannel)
  }

  fun canPostNotifications(context: Context): Boolean {
    if (Build.VERSION.SDK_INT >= 33 &&
      ContextCompat.checkSelfPermission(context, android.Manifest.permission.POST_NOTIFICATIONS) !=
      PackageManager.PERMISSION_GRANTED
    ) {
      return false
    }
    return NotificationManagerCompat.from(context).areNotificationsEnabled()
  }

  fun canPostPromotedNotifications(context: Context): Boolean {
    if (!canPostNotifications(context)) return false
    return NotificationManagerCompat.from(context).canPostPromotedNotifications()
  }

  fun openPromotedNotificationSettings(context: Context) {
    val intent = if (Build.VERSION.SDK_INT >= 36) {
      Intent("android.settings.MANAGE_APP_PROMOTED_NOTIFICATIONS").apply {
        putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        data = Uri.parse("package:${context.packageName}")
      }
    } else {
      Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
        putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
      }
    }
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    try {
      context.startActivity(intent)
    } catch (_: Exception) {
      val fallback = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
        putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      context.startActivity(fallback)
    }
  }

  private fun phaseAccentColor(phase: String): Int = when (phase) {
    "waiting_approval", "waiting_question", "waiting_plan" -> COLOR_YUERCHU_WARNING
    else -> COLOR_YUERCHU_ACCENT
  }

  fun buildLiveNotification(
    context: Context,
    conversationId: String,
    phase: String,
    shortText: String,
    title: String,
    detail: String,
    stepIndex: Int,
  ): Notification {
    ensureChannels(context)

    val isWaiting = phase == "waiting_approval" || phase == "waiting_question" || phase == "waiting_plan"
    val latestPrompt = if (isWaiting) LiveInteractionStore.latestPrompt() else null
    val contentPendingIntent = buildOverlayPendingIntent(
      context = context,
      requestCode = ID_AGENT_LIVE,
      approvalId = latestPrompt?.approvalId,
      conversationId = conversationId,
    )

    val accentColor = phaseAccentColor(phase)

    // Privacy-safe public version for locked screens.
    val publicVersion = NotificationCompat.Builder(context, CHANNEL_LIVE)
      .setSmallIcon(R.drawable.ic_stat_meridian)
      .setColor(accentColor)
      .setContentTitle("Meridian")
      .setContentText(if (isWaiting) "等待你的响应" else "正在后台处理任务")
      .setOngoing(true)
      .build()

    val extras = Bundle()
    extrasProvider.decorateLiveNotification(context, extras, phase, shortText, title, detail)

    val builder = NotificationCompat.Builder(context, CHANNEL_LIVE)
      .setSmallIcon(R.drawable.ic_stat_meridian)
      .setColor(accentColor)
      .setContentTitle(title)
      .setContentText(detail)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(publicVersion)
      .setContentIntent(contentPendingIntent)
      .setRequestPromotedOngoing(true)
      .setShortCriticalText(shortText.take(7))
      .addExtras(extras)

    if (phase == "waiting_question" && latestPrompt != null) {
      val singleFreeForm = latestPrompt.questions.size == 1 && latestPrompt.questions[0].options.isEmpty()
      if (singleFreeForm) {
        builder.addAction(buildDirectReplyAction(context, latestPrompt.approvalId, latestPrompt.questions[0].id))
      } else {
        builder.addAction(0, "去回复", contentPendingIntent)
      }
    } else if (phase == "waiting_plan") {
      builder.addAction(0, "查看", contentPendingIntent)
    }

    if (conversationId.isNotEmpty()) {
      val stopIntent = Intent(context, ApprovalActionReceiver::class.java).apply {
        action = ApprovalActionReceiver.ACTION_STOP_CONVERSATION
        putExtra(ApprovalActionReceiver.EXTRA_CONVERSATION_ID, conversationId)
      }
      val stopPendingIntent = PendingIntent.getBroadcast(
        context,
        ("stop:$conversationId").hashCode(),
        stopIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      builder.addAction(0, "停止", stopPendingIntent)
    }

    // Standard Android 16 ProgressStyle with Yuerchu semantic segment color so
    // SystemUI renders Yuerchu Blue/Amber rather than default Material 3 purple.
    val progressValue = (stepIndex.coerceAtLeast(1) * 15).coerceAtMost(95)
    val progressStyle = NotificationCompat.ProgressStyle()
      .setProgress(progressValue)
      .addProgressSegment(
        NotificationCompat.ProgressStyle.Segment(100).setColor(accentColor),
      )
    builder.setStyle(progressStyle)

    return builder.build()
  }

  fun updateLiveStatus(
    context: Context,
    conversationId: String,
    phase: String,
    shortText: String,
    title: String,
    detail: String,
    stepIndex: Int,
  ) {
    val prev = LiveInteractionStore.liveStatus.value
    val unchangedVisual = prev != null &&
      prev.conversationId == conversationId &&
      prev.phase == phase &&
      prev.shortText == shortText &&
      prev.title == title &&
      prev.detail == detail
    LiveInteractionStore.updateLiveStatus(
      LiveStatusSnapshot(
        conversationId = conversationId,
        phase = phase,
        shortText = shortText,
        title = title,
        detail = detail,
        stepIndex = stepIndex,
      ),
    )
    if (unchangedVisual && AgentForegroundService.isRunning) {
      return
    }
    ensureChannels(context)
    val notification = buildLiveNotification(
      context = context,
      conversationId = conversationId,
      phase = phase,
      shortText = shortText,
      title = title,
      detail = detail,
      stepIndex = stepIndex,
    )
    AgentForegroundService.startOrUpdate(context, notification)
  }

  fun showApprovalPromptJson(context: Context, payloadJson: String) {
    val prompt = ApprovalPromptPayload.fromJson(payloadJson) ?: return
    LiveInteractionStore.upsertPrompt(prompt)
    currentApprovalId = prompt.approvalId

    // Refresh Live Update slot so its tap action and inline reply reflect the newly arrived prompt.
    LiveInteractionStore.liveStatus.value?.let { status ->
      val liveNotification = buildLiveNotification(
        context = context,
        conversationId = status.conversationId,
        phase = status.phase,
        shortText = status.shortText,
        title = status.title,
        detail = status.detail,
        stepIndex = status.stepIndex,
      )
      AgentForegroundService.startOrUpdate(context, liveNotification)
    }

    // When Meridian is already in foreground, the in-app Yuerchu notification
    // stack / transcript card handles the prompt directly; avoid stacking a
    // vibrating system Heads-up banner over it.
    if (LiveInteractionStore.isMainActivityForeground) return
    if (!canPostNotifications(context)) return
    ensureChannels(context)

    val overlayPendingIntent = buildOverlayPendingIntent(
      context = context,
      requestCode = ("overlay:${prompt.approvalId}").hashCode(),
      approvalId = prompt.approvalId,
      conversationId = prompt.conversationId,
    )

    val accentColor = when {
      prompt.reviewerRationale != null || prompt.isEscalation -> COLOR_YUERCHU_DANGER
      else -> COLOR_YUERCHU_WARNING
    }

    val publicText = when (prompt.kind) {
      "question" -> "解锁以回复助手提问"
      "mode_transition" -> "解锁以查看计划确认"
      else -> "解锁以确认工具调用"
    }
    val publicVersion = NotificationCompat.Builder(context, CHANNEL_APPROVAL)
      .setSmallIcon(R.drawable.ic_stat_meridian)
      .setColor(accentColor)
      .setContentTitle(
        when (prompt.kind) {
          "question" -> "Meridian · 等待回复"
          "mode_transition" -> "Meridian · 计划待审阅"
          else -> "Meridian · 等待确认"
        },
      )
      .setContentText(publicText)
      .build()

    val builder = NotificationCompat.Builder(context, CHANNEL_APPROVAL)
      .setSmallIcon(R.drawable.ic_stat_meridian)
      .setColor(accentColor)
      .setContentTitle(prompt.title)
      .setContentText(prompt.detail)
      .setStyle(NotificationCompat.BigTextStyle().bigText(prompt.detail))
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setCategory(NotificationCompat.CATEGORY_STATUS)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(publicVersion)
      .setAutoCancel(false)
      .setContentIntent(overlayPendingIntent)

    when (prompt.kind) {
      "question" -> addQuestionActions(context, builder, prompt, overlayPendingIntent)
      "mode_transition" -> addModeTransitionActions(context, builder, prompt, overlayPendingIntent)
      else -> addToolApprovalActions(context, builder, prompt)
    }

    NotificationManagerCompat.from(context).notify(ID_APPROVAL_PROMPT, builder.build())
  }

  private fun addQuestionActions(
    context: Context,
    builder: NotificationCompat.Builder,
    prompt: ApprovalPromptPayload,
    overlayPendingIntent: PendingIntent,
  ) {
    val single = prompt.questions.singleOrNull()
    if (single != null && single.options.isEmpty()) {
      // Single free-form question: inline Direct Reply without leaving current app!
      builder.addAction(buildDirectReplyAction(context, prompt.approvalId, single.id))
      builder.addAction(0, "打开卡片", overlayPendingIntent)
      return
    }

    if (single != null && !single.multiSelect && single.options.size in 1..2 &&
      single.options.all { it.label.length <= 10 }
    ) {
      for (opt in single.options) {
        builder.addAction(
          0,
          opt.label,
          buildSelectOptionIntent(context, prompt.approvalId, single.id, opt.label),
        )
      }
      builder.addAction(0, "更多", overlayPendingIntent)
      return
    }

    // Multi-option, multi-select, or multi-question form: open translucent
    // Yuerchu bottom sheet over the current app (never fullscreen Meridian).
    builder.addAction(0, "去回复", overlayPendingIntent)
  }

  private fun addModeTransitionActions(
    context: Context,
    builder: NotificationCompat.Builder,
    prompt: ApprovalPromptPayload,
    overlayPendingIntent: PendingIntent,
  ) {
    val isExitPlan = prompt.toolName == "exit_plan" || prompt.toolName == "ExitPlanMode"
    if (isExitPlan) {
      builder.addAction(0, "查看计划", overlayPendingIntent)
      builder.addAction(0, "拒绝", buildApprovalActionIntent(context, prompt.approvalId, "deny"))
    } else {
      builder.addAction(0, "进入计划", buildApprovalActionIntent(context, prompt.approvalId, "approve"))
      builder.addAction(0, "拒绝", buildApprovalActionIntent(context, prompt.approvalId, "deny"))
    }
  }

  private fun addToolApprovalActions(
    context: Context,
    builder: NotificationCompat.Builder,
    prompt: ApprovalPromptPayload,
  ) {
    builder.addAction(0, "允许", buildApprovalActionIntent(context, prompt.approvalId, "approve"))
    when (prompt.secondaryAction) {
      "enable_auto_review" -> builder.addAction(
        0,
        "开启自动模式",
        buildApprovalActionIntent(context, prompt.approvalId, "enable_auto_review"),
      )
      "yolo" -> builder.addAction(
        0,
        "YOLO模式",
        buildApprovalActionIntent(context, prompt.approvalId, "yolo"),
      )
    }
    builder.addAction(0, "拒绝", buildApprovalActionIntent(context, prompt.approvalId, "deny"))
  }

  fun dismissApprovalPrompt(context: Context, approvalId: String?) {
    LiveInteractionStore.removePrompt(approvalId)
    if (approvalId == null || currentApprovalId == null || currentApprovalId == approvalId) {
      currentApprovalId = null
      NotificationManagerCompat.from(context).cancel(ID_APPROVAL_PROMPT)
    }
  }

  fun showAssistantReply(
    context: Context,
    conversationId: String,
    title: String,
    reply: String,
  ) {
    if (reply.isBlank()) return
    // When Meridian is already visible in foreground, the chat transcript shows
    // the reply directly; only post the banner when the user is in another app.
    if (LiveInteractionStore.isMainActivityForeground) return
    if (!canPostNotifications(context)) return
    ensureChannels(context)

    val openIntent = Intent(context, cn.yuxiaoqiu.meridian.MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or
        Intent.FLAG_ACTIVITY_SINGLE_TOP or
        Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    val openPendingIntent = PendingIntent.getActivity(
      context,
      ("reply_open:$conversationId").hashCode(),
      openIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    val publicVersion = NotificationCompat.Builder(context, CHANNEL_REPLY)
      .setSmallIcon(R.drawable.ic_stat_meridian)
      .setColor(COLOR_YUERCHU_ACCENT)
      .setContentTitle("Meridian")
      .setContentText("收到一条新回复")
      .build()

    val notification = NotificationCompat.Builder(context, CHANNEL_REPLY)
      .setSmallIcon(R.drawable.ic_stat_meridian)
      .setColor(COLOR_YUERCHU_ACCENT)
      .setContentTitle(title)
      .setContentText(reply)
      .setStyle(NotificationCompat.BigTextStyle().bigText(reply))
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(publicVersion)
      .setAutoCancel(true)
      .setSilent(true)
      .setContentIntent(openPendingIntent)
      .build()

    NotificationManagerCompat.from(context).notify(ID_ASSISTANT_REPLY, notification)
  }

  fun endLiveSession(context: Context) {
    currentApprovalId = null
    LiveInteractionStore.clearAll()
    NotificationManagerCompat.from(context).cancel(ID_APPROVAL_PROMPT)
    val fullyStopped = AgentForegroundService.stop(context)
    if (fullyStopped) {
      NotificationManagerCompat.from(context).cancel(ID_AGENT_LIVE)
    }
  }

  private fun buildOverlayPendingIntent(
    context: Context,
    requestCode: Int,
    approvalId: String?,
    conversationId: String?,
  ): PendingIntent {
    val intent = Intent(context, QuickInteractActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
      if (!approvalId.isNullOrEmpty()) {
        putExtra(QuickInteractActivity.EXTRA_APPROVAL_ID, approvalId)
      }
      if (!conversationId.isNullOrEmpty()) {
        putExtra(QuickInteractActivity.EXTRA_CONVERSATION_ID, conversationId)
      }
    }
    return PendingIntent.getActivity(
      context,
      requestCode,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  private fun buildDirectReplyAction(
    context: Context,
    approvalId: String,
    questionId: String,
  ): NotificationCompat.Action {
    val remoteInput = RemoteInput.Builder(ApprovalActionReceiver.KEY_DIRECT_REPLY)
      .setLabel("输入回复…")
      .build()
    val intent = Intent(context, ApprovalActionReceiver::class.java).apply {
      action = ApprovalActionReceiver.ACTION_REPLY_QUESTION
      putExtra(ApprovalActionReceiver.EXTRA_APPROVAL_ID, approvalId)
      putExtra(ApprovalActionReceiver.EXTRA_QUESTION_ID, questionId)
    }
    // RemoteInput requires FLAG_MUTABLE on Android 12+ so the system can attach user input.
    val flags = if (Build.VERSION.SDK_INT >= 31) {
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
    } else {
      PendingIntent.FLAG_UPDATE_CURRENT
    }
    val replyPendingIntent = PendingIntent.getBroadcast(
      context,
      ("reply:$approvalId:$questionId").hashCode(),
      intent,
      flags,
    )
    return NotificationCompat.Action.Builder(0, "快捷回复", replyPendingIntent)
      .addRemoteInput(remoteInput)
      .setAllowGeneratedReplies(false)
      .build()
  }

  private fun buildSelectOptionIntent(
    context: Context,
    approvalId: String,
    questionId: String,
    optionLabel: String,
  ): PendingIntent {
    val intent = Intent(context, ApprovalActionReceiver::class.java).apply {
      action = ApprovalActionReceiver.ACTION_SELECT_QUESTION_OPTION
      putExtra(ApprovalActionReceiver.EXTRA_APPROVAL_ID, approvalId)
      putExtra(ApprovalActionReceiver.EXTRA_QUESTION_ID, questionId)
      putExtra(ApprovalActionReceiver.EXTRA_OPTION_LABEL, optionLabel)
    }
    return PendingIntent.getBroadcast(
      context,
      ("opt:$approvalId:$questionId:$optionLabel").hashCode(),
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  private fun buildApprovalActionIntent(
    context: Context,
    approvalId: String,
    action: String,
  ): PendingIntent {
    val intent = Intent(context, ApprovalActionReceiver::class.java).apply {
      this.action = ApprovalActionReceiver.ACTION_RESOLVE_APPROVAL
      putExtra(ApprovalActionReceiver.EXTRA_APPROVAL_ID, approvalId)
      putExtra(ApprovalActionReceiver.EXTRA_DECISION, action)
    }
    return PendingIntent.getBroadcast(
      context,
      ("$approvalId:$action").hashCode(),
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }
}
