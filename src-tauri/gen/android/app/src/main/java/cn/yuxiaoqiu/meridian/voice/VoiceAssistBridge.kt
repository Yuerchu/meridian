package cn.yuxiaoqiu.meridian.voice

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

data class VoiceAssistUiState(
  val sessionId: Long = -1L,
  val phase: String = "idle",
  val speaking: Boolean = false,
  val rms: Float = 0f,
  val partialText: String = "",
  val lastCommittedText: String = "",
  val lastRoute: String = "",
  val summary: String = "准备就绪…",
  val conversationId: String = "",
  val error: String? = null,
  val hasScreenContext: Boolean = false,
  val foregroundPackage: String = "",
)

/**
 * Bidirectional JNI bridge between Kotlin (`MeridianApplication`,
 * `NativeAudioCapture`, `MeridianVoiceInteractionSession`) and Rust
 * (`src-tauri/src/android_bridge.rs`, `src-tauri/src/voice_assist.rs`).
 */
object VoiceAssistBridge {
  private val _uiState = MutableStateFlow(VoiceAssistUiState())
  val uiState: StateFlow<VoiceAssistUiState> = _uiState.asStateFlow()

  @Volatile
  var onTurnDispatched: ((sessionId: Long, route: String) -> Unit)? = null

  @Volatile
  var onTurnFinished: ((sessionId: Long, phase: String) -> Unit)? = null

  @JvmStatic
  external fun nativeInitProcess(appContext: Context)

  @JvmStatic
  external fun nativeEnsureRuntime(dataDir: String): String?

  @JvmStatic
  external fun nativeStartVoiceSession(
    screenshotPng: ByteArray?,
    assistTreeJson: String?,
    foregroundPackage: String?,
  ): Long

  @JvmStatic
  external fun nativeFeedPcm(sessionId: Long, pcm: ShortArray, count: Int)

  @JvmStatic
  external fun nativeFinishVoiceInput(sessionId: Long)

  @JvmStatic
  external fun nativeStopVoiceSession(sessionId: Long, cancelTurn: Boolean)

  @JvmStatic
  external fun nativeSubmitTextFallback(sessionId: Long, text: String)

  @JvmStatic
  external fun nativeFeedPushToTalkPcm(pcm: ShortArray, count: Int)

  fun resetForNewSession(hasScreenContext: Boolean, foregroundPackage: String) {
    _uiState.value = VoiceAssistUiState(
      phase = "starting",
      summary = "正在启动语音助手…",
      hasScreenContext = hasScreenContext,
      foregroundPackage = foregroundPackage,
    )
  }

  fun setSessionId(sessionId: Long) {
    _uiState.update { it.copy(sessionId = sessionId) }
  }

  fun setLocalError(message: String) {
    _uiState.update { it.copy(phase = "error", error = message, speaking = false, rms = 0f) }
  }

  // ---- Rust -> Kotlin JNI callbacks ----

  @JvmStatic
  @Suppress("UNUSED_PARAMETER")
  fun startNativePushToTalk(context: Context, collecting: Boolean) {
    // Both prewarm (`collecting=false`) and active recording (`collecting=true`)
    // open AudioRecord immediately; Rust's `android_ptt` drops frames until
    // collecting is flipped on.
    NativeAudioCapture.startPushToTalk(context)
  }

  @JvmStatic
  fun stopNativePushToTalk() {
    NativeAudioCapture.stop()
  }

  @JvmStatic
  fun onVadStateChanged(sessionId: Long, speaking: Boolean, rms: Float) {
    _uiState.update { current ->
      if (current.sessionId > 0L && current.sessionId != sessionId) current
      else current.copy(speaking = speaking, rms = rms)
    }
  }

  @JvmStatic
  fun onPartialTranscript(sessionId: Long, text: String) {
    _uiState.update { current ->
      if (current.sessionId > 0L && current.sessionId != sessionId) current
      else current.copy(partialText = text, error = null)
    }
  }

  @JvmStatic
  fun onUtteranceCommitted(sessionId: Long, text: String, routedAs: String) {
    _uiState.update { current ->
      if (current.sessionId > 0L && current.sessionId != sessionId) current
      else current.copy(
        partialText = "",
        lastCommittedText = text,
        lastRoute = routedAs,
        error = null,
      )
    }
    onTurnDispatched?.invoke(sessionId, routedAs)
  }

  @JvmStatic
  fun onAssistPhaseChanged(sessionId: Long, phase: String, summary: String, conversationId: String) {
    _uiState.update { current ->
      if (current.sessionId > 0L && current.sessionId != sessionId) current
      else current.copy(
        sessionId = sessionId,
        phase = phase,
        summary = summary,
        conversationId = conversationId,
        error = null,
      )
    }
    if (phase == "done" || phase == "cancelled") {
      onTurnFinished?.invoke(sessionId, phase)
    }
  }

  @JvmStatic
  fun onAssistError(sessionId: Long, message: String) {
    _uiState.update { current ->
      if (sessionId > 0L && current.sessionId > 0L && current.sessionId != sessionId) current
      else current.copy(phase = "error", error = message, speaking = false, rms = 0f)
    }
    onTurnFinished?.invoke(sessionId, "error")
  }
}
