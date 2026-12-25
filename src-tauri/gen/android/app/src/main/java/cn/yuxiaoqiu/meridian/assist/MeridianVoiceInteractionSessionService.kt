package cn.yuxiaoqiu.meridian.assist

import android.os.Bundle
import android.service.voice.VoiceInteractionSession
import android.service.voice.VoiceInteractionSessionService

/**
 * Factory service that constructs [MeridianVoiceInteractionSession] on each
 * system assistant invocation.
 */
class MeridianVoiceInteractionSessionService : VoiceInteractionSessionService() {
  override fun onNewSession(args: Bundle?): VoiceInteractionSession {
    return MeridianVoiceInteractionSession(this)
  }
}
