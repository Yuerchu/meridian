package cn.yuxiaoqiu.meridian.live

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import cn.yuxiaoqiu.meridian.LiveUpdateBridge
import cn.yuxiaoqiu.meridian.MainActivity
import cn.yuxiaoqiu.yuerchu.ui.components.YuerchuBadge
import cn.yuxiaoqiu.yuerchu.ui.components.YuerchuBadgeTone
import cn.yuxiaoqiu.yuerchu.ui.components.YuerchuButton
import cn.yuxiaoqiu.yuerchu.ui.components.YuerchuButtonSize
import cn.yuxiaoqiu.yuerchu.ui.components.YuerchuButtonVariant
import cn.yuxiaoqiu.yuerchu.ui.components.YuerchuDivider
import cn.yuxiaoqiu.yuerchu.ui.components.YuerchuTray
import cn.yuxiaoqiu.yuerchu.ui.theme.YuerchuSpace
import cn.yuxiaoqiu.yuerchu.ui.theme.YuerchuTheme
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * Translucent non-interrupting overlay Activity styled with `yuerchu-ui-compose`.
 *
 * Launched when tapping a Live Update capsule, question notification, or
 * approval banner. Renders a compact Yuerchu bottom tray directly over the
 * user's current app without waking fullscreen [MainActivity] or stealing the
 * user's task stack; finishes immediately after submitting an answer.
 */
class QuickInteractActivity : ComponentActivity() {
  private var requestedApprovalId = mutableStateOf<String?>(null)

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    requestedApprovalId.value = intent?.getStringExtra(EXTRA_APPROVAL_ID)

    setContent {
      YuerchuTheme {
        QuickInteractScreen(
          requestedApprovalId = requestedApprovalId.value,
          onResolveApproval = { approvalId, decision ->
            LiveUpdateManager.dismissApprovalPrompt(applicationContext, approvalId)
            executor.execute {
              LiveUpdateBridge.nativeResolveApproval(approvalId, decision)
            }
            if (LiveInteractionStore.pendingPrompts.value.isEmpty()) {
              finishSilently()
            }
          },
          onRespondQuestion = { approvalId, responseJson ->
            LiveUpdateManager.dismissApprovalPrompt(applicationContext, approvalId)
            executor.execute {
              LiveUpdateBridge.nativeRespondApproval(approvalId, responseJson)
            }
            if (LiveInteractionStore.pendingPrompts.value.isEmpty()) {
              finishSilently()
            }
          },
          onStopConversation = { conversationId ->
            executor.execute {
              LiveUpdateBridge.nativeStopConversation(conversationId)
            }
            finishSilently()
          },
          onOpenMeridian = {
            val launch = Intent(this, MainActivity::class.java).apply {
              flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            startActivity(launch)
            finishSilently()
          },
          onDismiss = { finishSilently() },
        )
      }
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    requestedApprovalId.value = intent.getStringExtra(EXTRA_APPROVAL_ID)
  }

  private fun finishSilently() {
    finish()
    @Suppress("DEPRECATION")
    overridePendingTransition(0, 0)
  }

  companion object {
    const val EXTRA_APPROVAL_ID = "approval_id"
    const val EXTRA_CONVERSATION_ID = "conversation_id"

    private val executor = Executors.newSingleThreadExecutor()
  }
}

@Composable
private fun QuickInteractScreen(
  requestedApprovalId: String?,
  onResolveApproval: (approvalId: String, decision: String) -> Unit,
  onRespondQuestion: (approvalId: String, responseJson: String) -> Unit,
  onStopConversation: (conversationId: String) -> Unit,
  onOpenMeridian: () -> Unit,
  onDismiss: () -> Unit,
) {
  val c = YuerchuTheme.colors
  val prompts by LiveInteractionStore.pendingPrompts.collectAsState()
  val liveStatus by LiveInteractionStore.liveStatus.collectAsState()

  val activePrompt = remember(prompts, requestedApprovalId) {
    if (!requestedApprovalId.isNullOrEmpty()) {
      prompts.firstOrNull { it.approvalId == requestedApprovalId } ?: prompts.lastOrNull()
    } else {
      prompts.lastOrNull()
    }
  }

  // Auto-dismiss once everything has settled so an empty overlay never lingers.
  LaunchedEffect(activePrompt, liveStatus) {
    if (activePrompt == null && liveStatus == null) {
      onDismiss()
    }
  }

  Box(
    modifier = Modifier
      .fillMaxSize()
      .background(c.overlay)
      .clickable(
        interactionSource = remember { MutableInteractionSource() },
        indication = null,
        onClick = onDismiss,
      ),
    contentAlignment = Alignment.BottomCenter,
  ) {
    Box(
      modifier = Modifier
        .fillMaxWidth()
        .navigationBarsPadding()
        .imePadding()
        .padding(horizontal = YuerchuSpace.s3, vertical = YuerchuSpace.s3)
        .clickable(
          interactionSource = remember { MutableInteractionSource() },
          indication = null,
          onClick = {},
        ),
    ) {
      when {
        activePrompt != null -> PromptTray(
          prompt = activePrompt,
          totalPending = prompts.size,
          onResolveApproval = onResolveApproval,
          onRespondQuestion = onRespondQuestion,
          onOpenMeridian = onOpenMeridian,
          onDismiss = onDismiss,
        )
        liveStatus != null -> LiveStatusTray(
          status = liveStatus!!,
          onStopConversation = onStopConversation,
          onOpenMeridian = onOpenMeridian,
          onDismiss = onDismiss,
        )
      }
    }
  }
}

@Composable
private fun PromptTray(
  prompt: ApprovalPromptPayload,
  totalPending: Int,
  onResolveApproval: (String, String) -> Unit,
  onRespondQuestion: (String, String) -> Unit,
  onOpenMeridian: () -> Unit,
  onDismiss: () -> Unit,
) {
  val (badgeText, badgeTone) = when (prompt.kind) {
    "question" -> "待回复" to YuerchuBadgeTone.Warning
    "mode_transition" -> "计划" to YuerchuBadgeTone.Accent
    else -> when {
      prompt.isEscalation -> "沙箱外重试" to YuerchuBadgeTone.Danger
      prompt.reviewerRationale != null -> "审查提醒" to YuerchuBadgeTone.Danger
      else -> "等待确认" to YuerchuBadgeTone.Warning
    }
  }

  val trayHeading = when (prompt.kind) {
    "question" -> "助手提问"
    "mode_transition" -> prompt.title.ifBlank { "模式切换" }
    else -> prompt.friendlyName.ifBlank { "工具确认" }
  }

  val traySubtitle = if (totalPending > 1) "还有 ${totalPending - 1} 项待处理" else null

  YuerchuTray(
    heading = trayHeading,
    description = traySubtitle,
    actions = {
      MeridianMarkBadge()
      Spacer(Modifier.width(YuerchuSpace.s1))
      YuerchuBadge(text = badgeText, tone = badgeTone, dot = true)
    },
    footer = {
      YuerchuButton(
        text = "打开 Meridian",
        onClick = onOpenMeridian,
        variant = YuerchuButtonVariant.Ghost,
        size = YuerchuButtonSize.Sm,
      )
      Spacer(Modifier.weight(1f))
      YuerchuButton(
        text = "稍后",
        onClick = onDismiss,
        variant = YuerchuButtonVariant.Ghost,
        size = YuerchuButtonSize.Sm,
      )
    },
  ) {
    when (prompt.kind) {
      "question" -> QuestionPromptBody(
        prompt = prompt,
        onSubmit = { json -> onRespondQuestion(prompt.approvalId, json) },
      )
      "mode_transition" -> ModeTransitionBody(
        prompt = prompt,
        onApprove = { onResolveApproval(prompt.approvalId, "approve") },
        onDeny = { onResolveApproval(prompt.approvalId, "deny") },
        onOpenMeridian = onOpenMeridian,
      )
      else -> ToolApprovalBody(
        prompt = prompt,
        onResolve = { decision -> onResolveApproval(prompt.approvalId, decision) },
      )
    }
  }
}

@Composable
private fun QuestionPromptBody(
  prompt: ApprovalPromptPayload,
  onSubmit: (String) -> Unit,
) {
  val c = YuerchuTheme.colors
  val selectedSingle = remember(prompt.approvalId) { mutableStateMapOf<String, String>() }
  val selectedMulti = remember(prompt.approvalId) { mutableStateMapOf<String, Set<String>>() }
  val freeText = remember(prompt.approvalId) { mutableStateMapOf<String, String>() }
  var validationError by remember(prompt.approvalId) { mutableStateOf<String?>(null) }

  val questions = remember(prompt) {
    if (prompt.questions.isNotEmpty()) {
      prompt.questions
    } else {
      listOf(
        AskQuestionItem(
          id = "question_0",
          question = prompt.detail.ifBlank { "请输入你的回复" },
          options = emptyList(),
          multiSelect = false,
          required = false,
          acceptsText = true,
        ),
      )
    }
  }

  Column(
    modifier = Modifier
      .fillMaxWidth()
      .heightIn(max = 420.dp)
      .verticalScroll(rememberScrollState()),
    verticalArrangement = Arrangement.spacedBy(YuerchuSpace.s4),
  ) {
    questions.forEachIndexed { idx, q ->
      if (idx > 0) YuerchuDivider()
      Column(verticalArrangement = Arrangement.spacedBy(YuerchuSpace.s2)) {
        Row(
          modifier = Modifier.fillMaxWidth(),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.SpaceBetween,
        ) {
          Text(
            text = if (questions.size > 1) "${idx + 1}. ${q.question}" else q.question,
            style = YuerchuTheme.typography.bodyMedium,
            color = c.text,
            modifier = Modifier.weight(1f),
          )
          if (q.required) {
            Spacer(Modifier.width(YuerchuSpace.s2))
            Text(
              text = "必填",
              style = YuerchuTheme.typography.caption,
              color = c.dangerFg,
            )
          }
        }

        if (q.options.isNotEmpty()) {
          Column(verticalArrangement = Arrangement.spacedBy(YuerchuSpace.s2)) {
            q.options.forEach { opt ->
              val isSelected = if (q.multiSelect) {
                selectedMulti[q.id]?.contains(opt.label) == true
              } else {
                selectedSingle[q.id] == opt.label
              }
              OptionChoiceRow(
                label = opt.label,
                description = opt.description,
                selected = isSelected,
                multiSelect = q.multiSelect,
                onClick = {
                  validationError = null
                  if (q.multiSelect) {
                    val cur = selectedMulti[q.id].orEmpty()
                    selectedMulti[q.id] = if (cur.contains(opt.label)) cur - opt.label else cur + opt.label
                  } else {
                    selectedSingle[q.id] = if (isSelected) "" else opt.label
                  }
                },
              )
            }
          }
        }

        if (q.options.isEmpty() || q.acceptsText) {
          val textValue = freeText[q.id].orEmpty()
          val placeholder = if (q.options.isEmpty()) "输入你的回复…" else "补充说明或自定义回答（可选）…"
          YuerchuTextInput(
            value = textValue,
            onValueChange = {
              validationError = null
              freeText[q.id] = it
            },
            placeholder = placeholder,
            minHeightDp = if (q.options.isEmpty()) 72 else 42,
          )
        }
      }
    }

    if (validationError != null) {
      Text(
        text = validationError!!,
        style = YuerchuTheme.typography.caption,
        color = c.dangerFg,
      )
    }
  }

  Spacer(Modifier.height(YuerchuSpace.s3))

  Row(
    modifier = Modifier.fillMaxWidth(),
    horizontalArrangement = Arrangement.End,
  ) {
    YuerchuButton(
      text = "提交回复",
      variant = YuerchuButtonVariant.Primary,
      size = YuerchuButtonSize.Md,
      modifier = Modifier.fillMaxWidth(),
      onClick = {
        val resultObj = JSONObject()
        var anyAnswered = false
        for (q in questions) {
          val note = freeText[q.id]?.trim().orEmpty()
          val answer = if (q.options.isEmpty()) {
            note
          } else if (q.multiSelect) {
            val picked = q.options.map { it.label }.filter { selectedMulti[q.id]?.contains(it) == true }
            val joined = picked.joinToString(", ")
            when {
              joined.isNotEmpty() && note.isNotEmpty() -> "$joined\n\nNotes: $note"
              joined.isNotEmpty() -> joined
              note.isNotEmpty() -> note
              else -> ""
            }
          } else {
            val picked = selectedSingle[q.id]?.trim().orEmpty()
            when {
              picked.isNotEmpty() && note.isNotEmpty() -> "$picked\n\nNotes: $note"
              picked.isNotEmpty() -> picked
              note.isNotEmpty() -> note
              else -> ""
            }
          }
          if (q.required && answer.isEmpty()) {
            validationError = "请先回答必填问题"
            return@YuerchuButton
          }
          if (answer.isNotEmpty()) {
            anyAnswered = true
            resultObj.put(q.id, answer)
          } else {
            resultObj.put(q.id, "(skipped)")
          }
        }
        if (!anyAnswered) {
          validationError = "请至少选择或输入一项回复"
          return@YuerchuButton
        }
        onSubmit(resultObj.toString())
      },
    )
  }
}

@Composable
private fun OptionChoiceRow(
  label: String,
  description: String?,
  selected: Boolean,
  multiSelect: Boolean,
  onClick: () -> Unit,
) {
  val c = YuerchuTheme.colors
  val shape = YuerchuTheme.shapes.controlSm
  val bg = if (selected) c.surfaceMuted else c.surface
  val borderColor = if (selected) c.ink else c.border
  val borderWidth = if (selected) 1.5.dp else 1.dp

  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clip(shape)
      .background(bg)
      .border(borderWidth, borderColor, shape)
      .clickable(
        interactionSource = remember { MutableInteractionSource() },
        indication = null,
        onClick = onClick,
      )
      .padding(horizontal = YuerchuSpace.s3, vertical = YuerchuSpace.s2 + 2.dp),
    verticalAlignment = Alignment.Top,
    horizontalArrangement = Arrangement.spacedBy(YuerchuSpace.s3),
  ) {
    val indicatorShape = if (multiSelect) RoundedCornerShape(5.dp) else YuerchuTheme.shapes.pill
    Box(
      modifier = Modifier
        .padding(top = 2.dp)
        .size(18.dp)
        .clip(indicatorShape)
        .background(if (selected) c.controlOn else Color.Transparent)
        .border(1.5.dp, if (selected) c.controlOn else c.borderControl, indicatorShape),
      contentAlignment = Alignment.Center,
    ) {
      if (selected) {
        Box(
          modifier = Modifier
            .size(if (multiSelect) 8.dp else 7.dp)
            .clip(if (multiSelect) RoundedCornerShape(2.dp) else YuerchuTheme.shapes.pill)
            .background(c.controlOnFg),
        )
      }
    }
    Column(
      modifier = Modifier.weight(1f),
      verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
      Text(
        text = label,
        style = YuerchuTheme.typography.bodyMedium,
        color = c.text,
      )
      if (!description.isNullOrBlank()) {
        Text(
          text = description,
          style = YuerchuTheme.typography.caption,
          color = c.textSecondary,
        )
      }
    }
  }
}

@Composable
private fun YuerchuTextInput(
  value: String,
  onValueChange: (String) -> Unit,
  placeholder: String,
  minHeightDp: Int,
) {
  val c = YuerchuTheme.colors
  val shape = YuerchuTheme.shapes.control
  Box(
    modifier = Modifier
      .fillMaxWidth()
      .defaultMinSize(minHeight = minHeightDp.dp)
      .clip(shape)
      .background(c.surfaceSunken)
      .border(1.dp, c.borderControl, shape)
      .padding(horizontal = YuerchuSpace.s3, vertical = YuerchuSpace.s2 + 2.dp),
    contentAlignment = Alignment.TopStart,
  ) {
    if (value.isEmpty()) {
      Text(
        text = placeholder,
        style = YuerchuTheme.typography.body,
        color = c.textSecondary,
      )
    }
    BasicTextField(
      value = value,
      onValueChange = onValueChange,
      textStyle = YuerchuTheme.typography.body.copy(color = c.text),
      cursorBrush = SolidColor(c.accent),
      modifier = Modifier.fillMaxWidth(),
    )
  }
}

@Composable
private fun ModeTransitionBody(
  prompt: ApprovalPromptPayload,
  onApprove: () -> Unit,
  onDeny: () -> Unit,
  onOpenMeridian: () -> Unit,
) {
  val c = YuerchuTheme.colors
  val isExitPlan = prompt.toolName == "exit_plan" || prompt.toolName == "ExitPlanMode"

  Text(
    text = prompt.detail.ifBlank {
      if (isExitPlan) "计划文档已准备好，请在确认后开始执行。" else "确认后将切换到只读计划模式。"
    },
    style = YuerchuTheme.typography.body,
    color = c.text,
  )

  Spacer(Modifier.height(YuerchuSpace.s4))

  if (isExitPlan) {
    Column(verticalArrangement = Arrangement.spacedBy(YuerchuSpace.s2)) {
      YuerchuButton(
        text = "在 Meridian 中审阅完整计划",
        onClick = onOpenMeridian,
        variant = YuerchuButtonVariant.Primary,
        modifier = Modifier.fillMaxWidth(),
      )
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(YuerchuSpace.s2),
      ) {
        YuerchuButton(
          text = "拒绝",
          onClick = onDeny,
          variant = YuerchuButtonVariant.Destructive,
          modifier = Modifier.weight(1f),
        )
        YuerchuButton(
          text = "直接批准执行",
          onClick = onApprove,
          variant = YuerchuButtonVariant.Secondary,
          modifier = Modifier.weight(1f),
        )
      }
    }
  } else {
    Row(
      modifier = Modifier.fillMaxWidth(),
      horizontalArrangement = Arrangement.spacedBy(YuerchuSpace.s2),
    ) {
      YuerchuButton(
        text = "拒绝",
        onClick = onDeny,
        variant = YuerchuButtonVariant.Destructive,
        modifier = Modifier.weight(1f),
      )
      YuerchuButton(
        text = "进入计划模式",
        onClick = onApprove,
        variant = YuerchuButtonVariant.Primary,
        modifier = Modifier.weight(1f),
      )
    }
  }
}

@Composable
private fun ToolApprovalBody(
  prompt: ApprovalPromptPayload,
  onResolve: (String) -> Unit,
) {
  val c = YuerchuTheme.colors
  val argLines = remember(prompt.rawArguments, prompt.detail) {
    formatArgumentPreview(prompt.rawArguments, prompt.detail)
  }

  Column(
    modifier = Modifier
      .fillMaxWidth()
      .heightIn(max = 320.dp)
      .verticalScroll(rememberScrollState()),
    verticalArrangement = Arrangement.spacedBy(YuerchuSpace.s3),
  ) {
    if (!prompt.reviewerRationale.isNullOrBlank()) {
      Box(
        modifier = Modifier
          .fillMaxWidth()
          .clip(YuerchuTheme.shapes.item)
          .background(c.dangerBg)
          .padding(horizontal = YuerchuSpace.s3, vertical = YuerchuSpace.s2),
      ) {
        Text(
          text = "自动审查拦截：${prompt.reviewerRationale}",
          style = YuerchuTheme.typography.smallMedium,
          color = c.dangerFg,
        )
      }
    }

    Box(
      modifier = Modifier
        .fillMaxWidth()
        .clip(YuerchuTheme.shapes.item)
        .background(c.surfaceSunken)
        .border(1.dp, c.border, YuerchuTheme.shapes.item)
        .padding(YuerchuSpace.s3),
    ) {
      Text(
        text = argLines,
        style = YuerchuTheme.typography.small.copy(fontFamily = FontFamily.Monospace),
        color = c.text,
      )
    }
  }

  Spacer(Modifier.height(YuerchuSpace.s4))

  Column(verticalArrangement = Arrangement.spacedBy(YuerchuSpace.s2)) {
    Row(
      modifier = Modifier.fillMaxWidth(),
      horizontalArrangement = Arrangement.spacedBy(YuerchuSpace.s2),
    ) {
      YuerchuButton(
        text = "拒绝",
        onClick = { onResolve("deny") },
        variant = YuerchuButtonVariant.Destructive,
        modifier = Modifier.weight(1f),
      )
      YuerchuButton(
        text = "允许",
        onClick = { onResolve("approve") },
        variant = YuerchuButtonVariant.Primary,
        modifier = Modifier.weight(1.4f),
      )
    }
    if (prompt.secondaryAction == "enable_auto_review" || prompt.secondaryAction == "yolo") {
      val secondaryLabel = if (prompt.secondaryAction == "enable_auto_review") {
        "允许并开启自动审查"
      } else {
        "本轮全部自动允许 (YOLO)"
      }
      YuerchuButton(
        text = secondaryLabel,
        onClick = { onResolve(prompt.secondaryAction) },
        variant = YuerchuButtonVariant.Secondary,
        size = YuerchuButtonSize.Sm,
        modifier = Modifier.fillMaxWidth(),
      )
    }
  }
}

@Composable
private fun LiveStatusTray(
  status: LiveStatusSnapshot,
  onStopConversation: (String) -> Unit,
  onOpenMeridian: () -> Unit,
  onDismiss: () -> Unit,
) {
  val c = YuerchuTheme.colors
  val progress = ((status.stepIndex.coerceAtLeast(1) * 15).coerceAtMost(95)) / 100f

  YuerchuTray(
    heading = status.title.removePrefix("Meridian · ").ifBlank { "正在运行" },
    actions = {
      MeridianMarkBadge()
      Spacer(Modifier.width(YuerchuSpace.s1))
      YuerchuBadge(text = status.shortText, tone = YuerchuBadgeTone.Accent, dot = true)
    },
    footer = {
      Spacer(Modifier.weight(1f))
      YuerchuButton(
        text = "收起",
        onClick = onDismiss,
        variant = YuerchuButtonVariant.Ghost,
        size = YuerchuButtonSize.Sm,
      )
    },
  ) {
    Text(
      text = status.detail,
      style = YuerchuTheme.typography.body,
      color = c.textSecondary,
      maxLines = 3,
      overflow = TextOverflow.Ellipsis,
    )

    Spacer(Modifier.height(YuerchuSpace.s3))

    // Yuerchu progress track with Blue accent fill (never Material 3 lavender).
    Box(
      modifier = Modifier
        .fillMaxWidth()
        .height(6.dp)
        .clip(YuerchuTheme.shapes.pill)
        .background(c.controlTrack),
    ) {
      Box(
        modifier = Modifier
          .fillMaxWidth(progress)
          .height(6.dp)
          .clip(YuerchuTheme.shapes.pill)
          .background(c.accent),
      )
    }

    Spacer(Modifier.height(YuerchuSpace.s4))

    Row(
      modifier = Modifier.fillMaxWidth(),
      horizontalArrangement = Arrangement.spacedBy(YuerchuSpace.s2),
    ) {
      if (status.conversationId.isNotEmpty()) {
        YuerchuButton(
          text = "停止任务",
          onClick = { onStopConversation(status.conversationId) },
          variant = YuerchuButtonVariant.Destructive,
          modifier = Modifier.weight(1f),
        )
      }
      YuerchuButton(
        text = "打开 Meridian",
        onClick = onOpenMeridian,
        variant = YuerchuButtonVariant.Primary,
        modifier = Modifier.weight(1.3f),
      )
    }
  }
}

/**
 * Exact Meridian meridian-ring brand mark (`src/lib/meridian-ring.ts`):
 * outer ring (r=40/100) + right-curving meridian half-ellipse (rx=21, ry=40).
 */
@Composable
private fun MeridianMarkBadge() {
  val brandBg = Color(0xFF1C2230)
  val brandRing = Color(0xFF8FB4FF)
  Box(
    modifier = Modifier
      .size(22.dp)
      .clip(RoundedCornerShape(6.dp))
      .background(brandBg),
    contentAlignment = Alignment.Center,
  ) {
    Canvas(modifier = Modifier.size(16.dp)) {
      val stroke = Stroke(width = size.minDimension * 0.085f, cap = StrokeCap.Butt)
      val r = size.minDimension * 0.40f
      val cx = size.width / 2f
      val cy = size.height / 2f
      drawCircle(color = brandRing, radius = r, center = Offset(cx, cy), style = stroke)
      val rx = size.minDimension * 0.21f
      drawArc(
        color = brandRing,
        startAngle = -90f,
        sweepAngle = 180f,
        useCenter = false,
        topLeft = Offset(cx - rx, cy - r),
        size = Size(rx * 2f, r * 2f),
        style = stroke,
      )
    }
  }
}

private fun formatArgumentPreview(rawArguments: String, fallbackDetail: String): String {
  return try {
    val obj = JSONObject(rawArguments)
    val keys = obj.keys()
    val lines = mutableListOf<String>()
    while (keys.hasNext() && lines.size < 6) {
      val key = keys.next()
      val value = obj.opt(key) ?: continue
      val str = value.toString().trim()
      if (str.isEmpty()) continue
      val clipped = if (str.length > 140) str.take(140) + "…" else str
      lines.add("$key: $clipped")
    }
    if (lines.isEmpty()) fallbackDetail else lines.joinToString("\n")
  } catch (_: Throwable) {
    fallbackDetail
  }
}
