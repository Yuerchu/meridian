package cn.yuxiaoqiu.meridian.assist

import android.os.Bundle
import android.service.voice.VoiceInteractionService
import android.service.voice.VoiceInteractionSession

/**
 * System default digital assistant service registered under
 * `android.service.voice.VoiceInteractionService`.
 *
 * When the user selects Meridian as the device's default digital assistant,
 * Android binds this service and keeps it ready so either system gestures or
 * Meridian's own triggers (Quick Settings Tile, Accessibility Button, Launcher
 * Shortcut) can pop up [MeridianVoiceInteractionSession] with full system
 * screen context and screenshot — bypassing OEM power-button hijacks.
 */
class MeridianVoiceInteractionService : VoiceInteractionService() {
  override fun onReady() {
    super.onReady()
    activeInstance = this
  }

  override fun onShutdown() {
    if (activeInstance === this) {
      activeInstance = null
    }
    super.onShutdown()
  }

  companion object {
    @Volatile
    private var activeInstance: MeridianVoiceInteractionService? = null

    fun isReady(): Boolean = activeInstance != null

    /**
     * Programmatically summon the system [MeridianVoiceInteractionSession]
     * with AssistStructure + screenshot capture. Returns `false` if Meridian is
     * not currently bound as the system default digital assistant.
     */
    fun requestShowSession(): Boolean {
      val svc = activeInstance ?: return false
      return try {
        svc.showSession(
          Bundle(),
          VoiceInteractionSession.SHOW_WITH_ASSIST or VoiceInteractionSession.SHOW_WITH_SCREENSHOT,
        )
        true
      } catch (_: Throwable) {
        false
      }
    }
  }
}
