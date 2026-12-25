package cn.yuxiaoqiu.meridian.assist

import android.app.assist.AssistStructure
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.service.voice.VoiceInteractionSession
import android.view.View
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.ViewCompositionStrategy
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.setViewTreeLifecycleOwner
import androidx.savedstate.SavedStateRegistry
import androidx.savedstate.SavedStateRegistryController
import androidx.savedstate.SavedStateRegistryOwner
import androidx.savedstate.setViewTreeSavedStateRegistryOwner
import cn.yuxiaoqiu.meridian.MainActivity
import cn.yuxiaoqiu.meridian.MeridianApplication
import cn.yuxiaoqiu.meridian.PhoneUseBridge
import cn.yuxiaoqiu.meridian.live.AgentForegroundService
import cn.yuxiaoqiu.meridian.voice.NativeAudioCapture
import cn.yuxiaoqiu.meridian.voice.VoiceAssistBridge
import cn.yuxiaoqiu.meridian.voice.VoiceAssistUiState
import cn.yuxiaoqiu.yuerchu.ui.components.YuerchuBadge
import cn.yuxiaoqiu.yuerchu.ui.components.YuerchuBadgeTone
import cn.yuxiaoqiu.yuerchu.ui.components.YuerchuButton
import cn.yuxiaoqiu.yuerchu.ui.components.YuerchuButtonSize
import cn.yuxiaoqiu.yuerchu.ui.components.YuerchuButtonVariant
import cn.yuxiaoqiu.yuerchu.ui.components.YuerchuDivider
import cn.yuxiaoqiu.yuerchu.ui.components.YuerchuTray
import cn.yuxiaoqiu.yuerchu.ui.theme.YuerchuSpace
import cn.yuxiaoqiu.yuerchu.ui.theme.YuerchuTheme
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * Translucent system-level Assist overlay powered by `:yuerchu-ui-compose`,
 * `NativeAudioCapture` (16 kHz PCM16 + hardware AEC), and Rust Silero VAD v5 +
 * streaming Zipformer ASR.
 *
 * Key lifecycle invariant:
 * - Captures initial `AssistStructure` + `onHandleScreenshot` before starting
 *   the streaming session so Round 1 already carries screen context.
 * - Immediately calls `hide()` once a turn is dispatched so the Assist window
 *   never blocks `MeridianA11yService` gestures or steals foreground focus.
 * - Promotes `AgentForegroundService` with `FOREGROUND_SERVICE_TYPE_MICROPHONE`
 *   while the turn runs so the user can still say "停" / steer hands-free, and
 *   releases the mic automatically as soon as the turn finishes or cancels.
 */
class MeridianVoiceInteractionSession(context: Context) :
  VoiceInteractionSession(context),
  LifecycleOwner,
  SavedStateRegistryOwner {

  private val lifecycleRegistry = LifecycleRegistry(this)
  private val savedStateController = SavedStateRegistryController.create(this)
  private val mainHandler = Handler(Looper.getMainLooper())
  private val worker = Executors.newSingleThreadExecutor { r ->
    Thread(r, "meridian-voice-assist-session").apply { isDaemon = true }
  }

  private val latestScreenshotPng = AtomicReference<ByteArray?>(null)
  private val latestAssistTreeJson = AtomicReference<String?>(null)
  private val latestForegroundPkg = AtomicReference<String>("")
  private val sessionStarted = AtomicBoolean(false)

  @Volatile
  private var activeSessionId: Long = -1L

  @Volatile
  private var handoffRunningInBackground: Boolean = false

  override val lifecycle: Lifecycle
    get() = lifecycleRegistry

  override val savedStateRegistry: SavedStateRegistry
    get() = savedStateController.savedStateRegistry

  override fun onCreate() {
    super.onCreate()
    savedStateController.performAttach()
    savedStateController.performRestore(null)
    lifecycleRegistry.handleLifecycleEvent(Lifecycle.Event.ON_CREATE)
  }

  override fun onCreateContentView(): View {
    val compose = ComposeView(context).apply {
      setViewCompositionStrategy(ViewCompositionStrategy.DisposeOnDetachedFromWindow)
      setContent {
        YuerchuTheme {
          val state by VoiceAssistBridge.uiState.collectAsState()
          VoiceAssistOverlaySheet(
            state = state,
            onManualSend = {
              val id = activeSessionId
              if (id > 0L) {
                worker.execute { VoiceAssistBridge.nativeFinishVoiceInput(id) }
              }
            },
            onSubmitText = { text ->
              val id = activeSessionId
              worker.execute {
                VoiceAssistBridge.nativeSubmitTextFallback(id, text)
              }
            },
            onStopAndClose = {
              teardownSession(cancelTurn = true)
              hide()
            },
            onOpenMeridian = {
              val launch = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                  Intent.FLAG_ACTIVITY_SINGLE_TOP or
                  Intent.FLAG_ACTIVITY_CLEAR_TOP
              }
              context.startActivity(launch)
              teardownSession(cancelTurn = false)
              hide()
            },
            onOpenMicSettings = {
              PhoneUseBridge.openPermissionSettings(context, "app_details")
              teardownSession(cancelTurn = false)
              hide()
            },
            onDismissBackdrop = {
              teardownSession(cancelTurn = false)
              hide()
            },
          )
        }
      }
    }
    compose.setViewTreeLifecycleOwner(this)
    compose.setViewTreeSavedStateRegistryOwner(this)
    return compose
  }

  override fun onHandleAssist(state: AssistState) {
    super.onHandleAssist(state)
    val structure = state.assistStructure ?: return
    val pkg = structure.activityComponent?.packageName.orEmpty()
    if (pkg.isNotEmpty()) {
      latestForegroundPkg.set(pkg)
    }
    val condensed = condenseAssistStructure(structure, maxNodes = 90)
    if (condensed.isNotEmpty()) {
      latestAssistTreeJson.set(condensed)
    }
    maybeBootstrapAndStartSession()
  }

  override fun onHandleScreenshot(screenshot: Bitmap?) {
    super.onHandleScreenshot(screenshot)
    if (screenshot != null) {
      worker.execute {
        val jpg = encodeScaledJpeg(screenshot, maxWidth = 540, quality = 75)
        if (jpg != null) {
          latestScreenshotPng.set(jpg)
        }
        maybeBootstrapAndStartSession()
      }
    } else {
      maybeBootstrapAndStartSession()
    }
  }

  override fun onShow(args: Bundle?, showFlags: Int) {
    super.onShow(args, showFlags)
    lifecycleRegistry.handleLifecycleEvent(Lifecycle.Event.ON_START)
    lifecycleRegistry.handleLifecycleEvent(Lifecycle.Event.ON_RESUME)

    handoffRunningInBackground = false
    sessionStarted.set(false)
    latestScreenshotPng.set(null)
    latestAssistTreeJson.set(null)
    latestForegroundPkg.set("")

    VoiceAssistBridge.resetForNewSession(hasScreenContext = false, foregroundPackage = "")
    VoiceAssistBridge.onTurnDispatched = { sid, route ->
      if (sid == activeSessionId) {
        when (route) {
          "new_turn" -> {
            handoffRunningInBackground = true
            AgentForegroundService.ensureMicrophoneForeground(context)
            mainHandler.post { hide() }
          }
          "hard_stop" -> {
            handoffRunningInBackground = false
            teardownSession(cancelTurn = false)
            mainHandler.post { hide() }
          }
        }
      }
    }
    VoiceAssistBridge.onTurnFinished = { sid, _ ->
      if (sid == activeSessionId && handoffRunningInBackground) {
        handoffRunningInBackground = false
        teardownSession(cancelTurn = false)
      }
    }

    // Wait briefly (~120ms) for onHandleAssist + onHandleScreenshot to land,
    // then start listening immediately even if the ROM withheld screenshot data.
    mainHandler.postDelayed({ maybeBootstrapAndStartSession() }, 120L)
  }

  override fun onHide() {
    lifecycleRegistry.handleLifecycleEvent(Lifecycle.Event.ON_PAUSE)
    lifecycleRegistry.handleLifecycleEvent(Lifecycle.Event.ON_STOP)
    if (!handoffRunningInBackground) {
      teardownSession(cancelTurn = false)
    }
    super.onHide()
  }

  override fun onDestroy() {
    handoffRunningInBackground = false
    teardownSession(cancelTurn = false)
    VoiceAssistBridge.onTurnDispatched = null
    VoiceAssistBridge.onTurnFinished = null
    lifecycleRegistry.handleLifecycleEvent(Lifecycle.Event.ON_DESTROY)
    worker.shutdown()
    super.onDestroy()
  }

  private fun maybeBootstrapAndStartSession() {
    if (!sessionStarted.compareAndSet(false, true)) return
    worker.execute {
      try {
        MeridianApplication.ensureSileroVadSynced(context.applicationContext)
        VoiceAssistBridge.nativeInitProcess(context.applicationContext)
        val err = VoiceAssistBridge.nativeEnsureRuntime(
          MeridianApplication.appDataDir(context.applicationContext).absolutePath,
        )
        if (!err.isNullOrBlank()) {
          VoiceAssistBridge.setLocalError("核心服务启动失败：$err")
          return@execute
        }

        val png = latestScreenshotPng.get()
        val tree = latestAssistTreeJson.get()
        val fg = latestForegroundPkg.get().ifBlank { null }
        val sid = VoiceAssistBridge.nativeStartVoiceSession(png, tree, fg)
        if (sid <= 0L) {
          return@execute
        }
        activeSessionId = sid
        VoiceAssistBridge.setSessionId(sid)

        if (!NativeAudioCapture.hasMicPermission(context)) {
          VoiceAssistBridge.setLocalError("需要麦克风权限才能语音输入（可直接打字或前往授权）")
          return@execute
        }
        NativeAudioCapture.startAssistStream(context, sid)
      } catch (t: Throwable) {
        VoiceAssistBridge.setLocalError(t.message ?: "启动语音助手失败")
      }
    }
  }

  private fun teardownSession(cancelTurn: Boolean) {
    val sid = activeSessionId
    activeSessionId = -1L
    NativeAudioCapture.stop()
    AgentForegroundService.onMicrophoneStopped(context)
    if (sid > 0L) {
      worker.execute {
        VoiceAssistBridge.nativeStopVoiceSession(sid, cancelTurn)
      }
    }
  }

  private fun encodeScaledJpeg(src: Bitmap, maxWidth: Int, quality: Int): ByteArray? {
    return try {
      val origW = src.width.coerceAtLeast(1)
      val origH = src.height.coerceAtLeast(1)
      val scaled = if (origW > maxWidth) {
        val targetH = ((origH.toLong() * maxWidth.toLong()) / origW.toLong()).toInt().coerceAtLeast(1)
        Bitmap.createScaledBitmap(src, maxWidth, targetH, true)
      } else {
        src
      }
      val out = ByteArrayOutputStream()
      scaled.compress(Bitmap.CompressFormat.JPEG, quality.coerceIn(40, 95), out)
      if (scaled !== src) scaled.recycle()
      out.toByteArray()
    } catch (_: Throwable) {
      null
    }
  }

  private fun condenseAssistStructure(structure: AssistStructure, maxNodes: Int): String {
    val arr = JSONArray()
    var nextId = 0

    fun walk(node: AssistStructure.ViewNode, parentLeft: Int, parentTop: Int, depth: Int) {
      if (arr.length() >= maxNodes || depth > 24) return
      if (node.visibility != View.VISIBLE) return
      val left = parentLeft + node.left
      val top = parentTop + node.top
      val width = node.width
      val height = node.height
      val text = node.text?.toString()?.trim().orEmpty()
      val desc = node.contentDescription?.toString()?.trim().orEmpty()
      val idEntry = node.idEntry?.trim().orEmpty()
      val clickable = node.isClickable
      val editable = node.inputType != 0

      if (width > 0 && height > 0 && (clickable || editable || text.isNotEmpty() || desc.isNotEmpty())) {
        arr.put(
          JSONObject().apply {
            put("id", nextId++)
            if (text.isNotEmpty()) put("text", text.take(80))
            if (desc.isNotEmpty()) put("content_desc", desc.take(80))
            if (idEntry.isNotEmpty()) put("resource_id", idEntry.take(60))
            put("x", left)
            put("y", top)
            put("w", width)
            put("h", height)
            if (clickable) put("clickable", true)
            if (editable) put("editable", true)
          },
        )
      }
      for (i in 0 until node.childCount) {
        if (arr.length() >= maxNodes) break
        val child = node.getChildAt(i) ?: continue
        walk(child, left, top, depth + 1)
      }
    }

    for (i in 0 until structure.windowNodeCount) {
      val root = structure.getWindowNodeAt(i)?.rootViewNode ?: continue
      walk(root, 0, 0, 0)
    }
    return if (arr.length() == 0) "" else arr.toString()
  }
}

@Composable
internal fun VoiceAssistOverlaySheet(
  state: VoiceAssistUiState,
  onManualSend: () -> Unit,
  onSubmitText: (String) -> Unit,
  onStopAndClose: () -> Unit,
  onOpenMeridian: () -> Unit,
  onOpenMicSettings: () -> Unit,
  onDismissBackdrop: () -> Unit,
) {
  val c = YuerchuTheme.colors
  var showKeyboardInput by remember { mutableStateOf(false) }
  var draftText by remember { mutableStateOf("") }

  val (badgeText, badgeTone) = when {
    state.error != null -> "异常" to YuerchuBadgeTone.Danger
    state.speaking -> "说话中" to YuerchuBadgeTone.Accent
    state.phase == "listening" -> "聆听中" to YuerchuBadgeTone.Accent
    state.phase == "thinking" || state.phase == "calling_tool" -> "执行中" to YuerchuBadgeTone.Warning
    else -> "就绪" to YuerchuBadgeTone.Info
  }

  val subtitle = state.foregroundPackage
    .takeIf { it.isNotEmpty() }
    ?.let { "当前应用：${it.substringAfterLast('.')}" }

  Box(
    modifier = Modifier
      .fillMaxSize()
      .background(c.overlay)
      .clickable(
        interactionSource = remember { MutableInteractionSource() },
        indication = null,
        onClick = onDismissBackdrop,
      ),
    contentAlignment = Alignment.BottomCenter,
  ) {
    Box(
      modifier = Modifier
        .fillMaxWidth()
        .imePadding()
        .navigationBarsPadding()
        .padding(horizontal = YuerchuSpace.s3, vertical = YuerchuSpace.s3)
        .clickable(
          interactionSource = remember { MutableInteractionSource() },
          indication = null,
          onClick = {},
        ),
    ) {
      YuerchuTray(
        heading = "Meridian 语音助手",
        description = subtitle,
        actions = {
          YuerchuBadge(text = badgeText, tone = badgeTone, dot = true)
        },
        footer = {
          if (state.error?.contains("麦克风") == true) {
            YuerchuButton(
              text = "去授权",
              size = YuerchuButtonSize.Sm,
              variant = YuerchuButtonVariant.Primary,
              onClick = onOpenMicSettings,
            )
          } else if (state.partialText.isNotBlank()) {
            YuerchuButton(
              text = "立即发送",
              size = YuerchuButtonSize.Sm,
              variant = YuerchuButtonVariant.Primary,
              onClick = onManualSend,
            )
          }
          YuerchuButton(
            text = if (showKeyboardInput) "收起键盘" else "打字",
            size = YuerchuButtonSize.Sm,
            variant = YuerchuButtonVariant.Secondary,
            onClick = { showKeyboardInput = !showKeyboardInput },
          )
          YuerchuButton(
            text = "打开主界面",
            size = YuerchuButtonSize.Sm,
            variant = YuerchuButtonVariant.Ghost,
            onClick = onOpenMeridian,
          )
          Spacer(modifier = Modifier.weight(1f))
          YuerchuButton(
            text = "停止",
            size = YuerchuButtonSize.Sm,
            variant = YuerchuButtonVariant.Destructive,
            onClick = onStopAndClose,
          )
        },
      ) {
        Column(
          modifier = Modifier.fillMaxWidth(),
          verticalArrangement = Arrangement.spacedBy(YuerchuSpace.s2),
        ) {
          // Live Silero VAD RMS waveform bar + real-time partial transcript
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .heightIn(min = 28.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
          ) {
            val level = state.rms.coerceIn(0.05f, 1f)
            val weights = listOf(0.45f, 0.75f, 1.0f, 0.85f, 0.6f, 0.9f, 0.5f)
            weights.forEach { w ->
              val barHeight = (6f + 18f * level * w).dp
              Box(
                modifier = Modifier
                  .width(4.dp)
                  .height(barHeight)
                  .clip(RoundedCornerShape(2.dp))
                  .background(
                    if (state.speaking) c.accent
                    else c.textMuted.copy(alpha = 0.45f),
                  ),
              )
            }
            Spacer(modifier = Modifier.width(YuerchuSpace.s2))
            Text(
              text = state.error
                ?: state.partialText.ifBlank { state.lastCommittedText.ifBlank { state.summary } },
              color = if (state.error != null) c.dangerFg else c.text,
              fontSize = 14.sp,
              maxLines = 3,
              overflow = TextOverflow.Ellipsis,
            )
          }

          if (showKeyboardInput) {
            YuerchuDivider()
            Row(
              modifier = Modifier.fillMaxWidth(),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(YuerchuSpace.s2),
            ) {
              BasicTextField(
                value = draftText,
                onValueChange = { draftText = it },
                singleLine = true,
                textStyle = TextStyle(color = c.text, fontSize = 14.sp),
                cursorBrush = SolidColor(c.accent),
                modifier = Modifier
                  .weight(1f)
                  .clip(RoundedCornerShape(10.dp))
                  .background(c.surfaceSunken)
                  .padding(horizontal = 12.dp, vertical = 10.dp),
              )
              YuerchuButton(
                text = "发送",
                size = YuerchuButtonSize.Sm,
                variant = YuerchuButtonVariant.Primary,
                enabled = draftText.isNotBlank(),
                onClick = {
                  val toSend = draftText.trim()
                  if (toSend.isNotEmpty()) {
                    draftText = ""
                    onSubmitText(toSend)
                  }
                },
              )
            }
          }
        }
      }
    }
  }
}
