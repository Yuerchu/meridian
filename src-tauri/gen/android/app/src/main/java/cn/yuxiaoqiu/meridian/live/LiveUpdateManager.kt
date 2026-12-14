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
import androidx.core.content.ContextCompat
import cn.yuxiaoqiu.meridian.MainActivity
import cn.yuxiaoqiu.meridian.R

/**
 * Owns Android 16 Live Updates (Promoted Ongoing Notifications) and the
 * companion high-priority approval banner.
 *
 * Design split:
 * - Slot 1 ([ID_AGENT_LIVE]): Ongoing promoted Live Update bound to
 *   [AgentForegroundService]. Surfaces in Pixel status chips, HyperOS Super
 *   Island, ColorOS Live Alerts, OriginOS Atomic Island, and Samsung Now Bar
 *   via standard Android 16 APIs, degrading to a pinned ongoing notification
 *   on Android <= 15.
 * - Slot 2 ([ID_APPROVAL_PROMPT]): Transient IMPORTANCE_HIGH Heads-up banner
 *   with up to 3 BroadcastReceiver action buttons (`Allow`, dynamic
 *   `Enable Auto-Review` or `YOLO`, `Deny`) so approving never launches
 *   [MainActivity] or steals foreground focus from the active app.
 */
object LiveUpdateManager {
  const val CHANNEL_LIVE = "meridian_agent_live"
  const val CHANNEL_APPROVAL = "meridian_agent_approval"

  const val ID_AGENT_LIVE = 41001
  const val ID_APPROVAL_PROMPT = 41002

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
      "Meridian 工具确认",
      NotificationManager.IMPORTANCE_HIGH,
    ).apply {
      description = "需要你手动确认的工具调用提醒，支持直接在横幅中不切屏审批"
      enableVibration(true)
      setShowBadge(true)
      lockscreenVisibility = Notification.VISIBILITY_PRIVATE
    }

    nm.createNotificationChannel(liveChannel)
    nm.createNotificationChannel(approvalChannel)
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

    val launchIntent = Intent(context, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    val contentPendingIntent = PendingIntent.getActivity(
      context,
      ID_AGENT_LIVE,
      launchIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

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

    // Privacy-safe public version for locked screens.
    val publicVersion = NotificationCompat.Builder(context, CHANNEL_LIVE)
      .setSmallIcon(R.drawable.ic_stat_meridian)
      .setContentTitle("Meridian")
      .setContentText("正在后台处理任务")
      .setOngoing(true)
      .build()

    val extras = Bundle()
    extrasProvider.decorateLiveNotification(context, extras, phase, shortText, title, detail)

    val builder = NotificationCompat.Builder(context, CHANNEL_LIVE)
      .setSmallIcon(R.drawable.ic_stat_meridian)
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
      .addAction(0, "停止", stopPendingIntent)
      .addExtras(extras)

    // Use standard Android 16 ProgressStyle (custom RemoteViews are forbidden
    // for Live Updates promotion). Map unbounded multi-step agent turns onto a
    // clean bounded 0..100 scale that advances visually with each tool round.
    val progressStyle = NotificationCompat.ProgressStyle()
      .setProgress((stepIndex.coerceAtLeast(1) * 15).coerceAtMost(95))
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

  fun showApprovalPrompt(
    context: Context,
    approvalId: String,
    conversationId: String,
    toolName: String,
    title: String,
    detail: String,
    secondaryAction: String,
  ) {
    if (!canPostNotifications(context)) return
    ensureChannels(context)
    currentApprovalId = approvalId

    val launchIntent = Intent(context, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    val contentPendingIntent = PendingIntent.getActivity(
      context,
      ID_APPROVAL_PROMPT,
      launchIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    val approvePending = buildApprovalActionIntent(context, approvalId, "approve")
    val secondaryLabel = if (secondaryAction == "enable_auto_review") "开启自动模式" else "YOLO模式"
    val secondaryPending = buildApprovalActionIntent(context, approvalId, secondaryAction)
    val denyPending = buildApprovalActionIntent(context, approvalId, "deny")

    val publicVersion = NotificationCompat.Builder(context, CHANNEL_APPROVAL)
      .setSmallIcon(R.drawable.ic_stat_meridian)
      .setContentTitle("Meridian · 等待确认")
      .setContentText("解锁以确认工具调用")
      .build()

    val notification = NotificationCompat.Builder(context, CHANNEL_APPROVAL)
      .setSmallIcon(R.drawable.ic_stat_meridian)
      .setContentTitle(title)
      .setContentText(detail)
      .setStyle(NotificationCompat.BigTextStyle().bigText(detail))
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setCategory(NotificationCompat.CATEGORY_STATUS)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(publicVersion)
      .setAutoCancel(false)
      .setContentIntent(contentPendingIntent)
      .addAction(0, "允许", approvePending)
      .addAction(0, secondaryLabel, secondaryPending)
      .addAction(0, "拒绝", denyPending)
      .build()

    NotificationManagerCompat.from(context).notify(ID_APPROVAL_PROMPT, notification)
  }

  fun dismissApprovalPrompt(context: Context, approvalId: String?) {
    if (approvalId == null || currentApprovalId == null || currentApprovalId == approvalId) {
      currentApprovalId = null
      NotificationManagerCompat.from(context).cancel(ID_APPROVAL_PROMPT)
    }
  }

  fun endLiveSession(context: Context) {
    currentApprovalId = null
    NotificationManagerCompat.from(context).cancel(ID_APPROVAL_PROMPT)
    AgentForegroundService.stop(context)
    NotificationManagerCompat.from(context).cancel(ID_AGENT_LIVE)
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
