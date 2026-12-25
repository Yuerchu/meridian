package cn.yuxiaoqiu.meridian.assist

import android.content.Intent
import android.speech.RecognitionService
import android.speech.SpeechRecognizer

/**
 * Companion [RecognitionService] required by Android's [android.service.voice.VoiceInteractionServiceInfo]
 * so Meridian qualifies for [android.app.role.RoleManager.ROLE_ASSISTANT] in
 * system "Default digital assistant app" settings.
 *
 * Meridian performs real-time Silero VAD + sherpa-onnx streaming ASR directly
 * inside [MeridianVoiceInteractionSession]; external third-party SpeechRecognizer
 * clients are declined cleanly rather than left hanging.
 */
class MeridianRecognitionService : RecognitionService() {
  override fun onStartListening(recognizerIntent: Intent?, listener: Callback?) {
    try {
      listener?.error(SpeechRecognizer.ERROR_CLIENT)
    } catch (_: Throwable) {
    }
  }

  override fun onCancel(listener: Callback?) {
    // Nothing active to cancel.
  }

  override fun onStopListening(listener: Callback?) {
    try {
      listener?.endOfSpeech()
    } catch (_: Throwable) {
    }
  }
}
