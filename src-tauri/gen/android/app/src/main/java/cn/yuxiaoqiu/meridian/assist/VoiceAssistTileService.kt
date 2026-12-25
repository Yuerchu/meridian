package cn.yuxiaoqiu.meridian.assist

import android.app.PendingIntent
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/**
 * Quick Settings Tile ("Meridian 语音助手") allowing one-tap summoning of the
 * Voice Assist overlay from the Android Control Center / Notification Shade on
 * Chinese OEM ROMs (HyperOS / ColorOS / OriginOS) that hijack power/home keys.
 */
class VoiceAssistTileService : TileService() {
  override fun onStartListening() {
    super.onStartListening()
    qsTile?.apply {
      state = Tile.STATE_INACTIVE
      updateTile()
    }
  }

  override fun onClick() {
    super.onClick()
    // Allow slightly longer delay (280ms) for the Control Center shade to finish
    // collapsing before VoiceInteractionService screenshots the underlying app.
    val intent = VoiceAssistTriggerActivity.createIntent(this, delayMs = 200L)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      val pi = PendingIntent.getActivity(
        this,
        0x4D56,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      startActivityAndCollapse(pi)
    } else {
      @Suppress("DEPRECATION")
      startActivityAndCollapse(intent)
    }
  }
}
