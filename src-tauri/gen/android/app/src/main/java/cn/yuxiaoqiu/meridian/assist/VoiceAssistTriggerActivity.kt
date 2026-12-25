package cn.yuxiaoqiu.meridian.assist

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Base64
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import cn.yuxiaoqiu.meridian.MainActivity
import cn.yuxiaoqiu.meridian.MeridianApplication
import cn.yuxiaoqiu.meridian.PhoneUseBridge
import cn.yuxiaoqiu.meridian.live.AgentForegroundService
import cn.yuxiaoqiu.meridian.phone.MeridianA11yService
import cn.yuxiaoqiu.meridian.voice.NativeAudioCapture
import cn.yuxiaoqiu.meridian.voice.VoiceAssistBridge
import cn.yuxiaoqiu.yuerchu.ui.theme.YuerchuTheme
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Translucent entry point for summoning Meridian Voice Assist from OEM-safe
 * triggers (Quick Settings Tile, Launcher Shortcut, Accessibility Button, or
 * third-party gestures / sidebars) without fighting HyperOS/ColorOS/OriginOS
 * power-button assistant hijacks.
 *
 * - If [MeridianVoiceInteractionService] is bound as the system default digital
 *   assistant, this activity finishes immediately and delegates to
 *   [MeridianVoiceInteractionService.requestShowSession] after a brief delay so
 *   the system captures the underlying foreground app cleanly.
 * - Otherwise (e.g., OEM reverted the default assistant or user hasn't switched
 *   it yet), this activity hosts the exact same [VoiceAssistOverlaySheet]
 *   directly in a translucent overlay window and runs the same Silero VAD +
 *   streaming ASR pipeline.
 */
class VoiceAssistTriggerActivity : ComponentActivity() {
  private val mainHandler = Handler(Looper.getMainLooper())
  private val worker = Executors.newSingleThreadExecutor { r ->
    Thread(r, "meridian-voice-assist-overlay").apply { isDaemon = true }
  }
  private val sessionStarted = AtomicBoolean(false)

  @Volatile
  private var activeSessionId: Long = -1L

  @Volatile
  private var handoffRunningInBackground: Boolean = false

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    val delayMs = intent?.getLongExtra(EXTRA_DELAY_MS, 140L) ?: 140L
    val forceFallback = intent?.getBooleanExtra(EXTRA_FORCE_FALLBACK, false) ?: false
    if (!forceFallback && MeridianVoiceInteractionService.isReady()) {
      finish()
      @Suppress("DEPRECATION")
      overridePendingTransition(0, 0)
      mainHandler.postDelayed({
        if (!MeridianVoiceInteractionService.requestShowSession()) {
          // Service disconnected during the brief delay — reopen in fallback mode.
          val fallback = createIntent(applicationContext, forceFallback = true)
          applicationContext.startActivity(fallback)
        }
      }, delayMs)
      return
    }

    // Fallback translucent overlay mode (works even without ROLE_ASSISTANT).
    handoffRunningInBackground = false
    VoiceAssistBridge.resetForNewSession(hasScreenContext = false, foregroundPackage = "")
    VoiceAssistBridge.onTurnDispatched = { sid, route ->
      if (sid == activeSessionId) {
        when (route) {
          "new_turn" -> {
            handoffRunningInBackground = true
            AgentForegroundService.ensureMicrophoneForeground(applicationContext)
            mainHandler.post { finishOverlay() }
          }
          "hard_stop" -> {
            handoffRunningInBackground = false
            teardownSession(cancelTurn = false)
            mainHandler.post { finishOverlay() }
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

    setContent {
      YuerchuTheme {
        val state by VoiceAssistBridge.uiState.collectAsState()
        VoiceAssistOverlaySheet(
          state = state,
          onManualSend = {
            val sid = activeSessionId
            if (sid > 0L) {
              worker.execute { VoiceAssistBridge.nativeFinishVoiceInput(sid) }
            }
          },
          onSubmitText = { text ->
            val sid = activeSessionId
            if (sid > 0L && text.isNotBlank()) {
              worker.execute { VoiceAssistBridge.nativeSubmitTextFallback(sid, text.trim()) }
            }
          },
          onStopAndClose = {
            handoffRunningInBackground = false
            teardownSession(cancelTurn = true)
            finishOverlay()
          },
          onOpenMeridian = {
            handoffRunningInBackground = false
            teardownSession(cancelTurn = false)
            openMainActivity()
            finishOverlay()
          },
          onOpenMicSettings = {
            PhoneUseBridge.openPermissionSettings(this, "app_details")
          },
          onDismissBackdrop = {
            handoffRunningInBackground = false
            teardownSession(cancelTurn = false)
            finishOverlay()
          },
        )
      }
    }

    startFallbackSession()
  }

  override fun onDestroy() {
    if (!handoffRunningInBackground) {
      teardownSession(cancelTurn = false)
    }
    if (activeSessionId > 0L && !handoffRunningInBackground) {
      VoiceAssistBridge.onTurnDispatched = null
      VoiceAssistBridge.onTurnFinished = null
    }
    worker.shutdown()
    super.onDestroy()
  }

  private fun startFallbackSession() {
    if (!sessionStarted.compareAndSet(false, true)) return
    worker.execute {
      try {
        MeridianApplication.ensureSileroVadSynced(applicationContext)
        VoiceAssistBridge.nativeInitProcess(applicationContext)
        val err = VoiceAssistBridge.nativeEnsureRuntime(
          MeridianApplication.appDataDir(applicationContext).absolutePath,
        )
        if (!err.isNullOrBlank()) {
          VoiceAssistBridge.setLocalError("核心服务启动失败：$err")
          return@execute
        }

        // Best-effort screen context from Phone Use if Accessibility / privileged driver is ready.
        var fgPkg: String? = null
        var uiTreeJson: String? = null
        var screenshotPng: ByteArray? = null
        try {
          val svc = MeridianA11yService.instance
          if (svc != null) {
            val candidatePkg = svc.currentForegroundPackage()
            if (candidatePkg.isNotBlank() && candidatePkg != packageName) {
              fgPkg = candidatePkg
            }
            uiTreeJson = svc.dumpUiTree(maxNodes = 120, clickableOnly = false).toString()
            val screenJson = JSONObject(PhoneUseBridge.captureScreenJson(applicationContext, 720))
            val b64 = screenJson.optString("png_base64", "")
            if (b64.isNotBlank()) {
              screenshotPng = Base64.decode(b64, Base64.DEFAULT)
            }
          }
        } catch (_: Throwable) {
          // Optional screen context — never block voice capture if unavailable.
        }

        VoiceAssistBridge.resetForNewSession(
          hasScreenContext = screenshotPng != null || !uiTreeJson.isNullOrBlank(),
          foregroundPackage = fgPkg.orEmpty(),
        )

        val sid = VoiceAssistBridge.nativeStartVoiceSession(screenshotPng, uiTreeJson, fgPkg)
        if (sid <= 0L) return@execute
        activeSessionId = sid
        VoiceAssistBridge.setSessionId(sid)

        if (!NativeAudioCapture.hasMicPermission(this)) {
          VoiceAssistBridge.setLocalError("需要麦克风权限才能语音输入（可直接打字或前往授权）")
          return@execute
        }
        NativeAudioCapture.startAssistStream(applicationContext, sid)
      } catch (t: Throwable) {
        VoiceAssistBridge.setLocalError(t.message ?: "启动语音助手失败")
      }
    }
  }

  private fun teardownSession(cancelTurn: Boolean) {
    NativeAudioCapture.stop()
    AgentForegroundService.onMicrophoneStopped(applicationContext)
    val sid = activeSessionId
    activeSessionId = -1L
    if (sid > 0L) {
      worker.execute {
        try {
          VoiceAssistBridge.nativeStopVoiceSession(sid, cancelTurn)
        } catch (_: Throwable) {
        }
      }
    }
  }

  private fun openMainActivity() {
    val intent = Intent(this, MainActivity::class.java).apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }
    startActivity(intent)
  }

  private fun finishOverlay() {
    finish()
    @Suppress("DEPRECATION")
    overridePendingTransition(0, 0)
  }

  companion object {
    const val ACTION_VOICE_ASSIST = "cn.yuxiaoqiu.meridian.action.VOICE_ASSIST"
    private const val EXTRA_DELAY_MS = "delay_ms"
    private const val EXTRA_FORCE_FALLBACK = "force_fallback"

    fun createIntent(
      context: Context,
      delayMs: Long = 140L,
      forceFallback: Boolean = false,
    ): Intent = Intent(context, VoiceAssistTriggerActivity::class.java).apply {
      action = ACTION_VOICE_ASSIST
      addFlags(
        Intent.FLAG_ACTIVITY_NEW_TASK or
          Intent.FLAG_ACTIVITY_CLEAR_TOP or
          Intent.FLAG_ACTIVITY_NO_ANIMATION,
      )
      putExtra(EXTRA_DELAY_MS, delayMs)
      putExtra(EXTRA_FORCE_FALLBACK, forceFallback)
    }

    /**
     * Launch directly from an in-app / AccessibilityService context where no
     * notification shade needs to collapse first.
     */
    fun launchDirectly(context: Context) {
      if (MeridianVoiceInteractionService.requestShowSession()) {
        return
      }
      context.startActivity(createIntent(context, delayMs = 0L, forceFallback = true))
    }
  }
}
