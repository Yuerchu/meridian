package cn.yuxiaoqiu.meridian.live

import android.content.Context
import android.os.Bundle

/**
 * Extension hook for optional OEM-proprietary island templates (e.g. HyperOS
 * `miui.focus.param`, ColorOS Pantanal extras) if Meridian later registers
 * enterprise OEM channels. Standard Android 16 Live Updates work out of the
 * box via [NoOpIslandExtrasProvider] with zero vendor whitelisting.
 */
interface IslandExtrasProvider {
  fun decorateLiveNotification(
    context: Context,
    extras: Bundle,
    phase: String,
    shortText: String,
    title: String,
    detail: String,
  )
}

object NoOpIslandExtrasProvider : IslandExtrasProvider {
  override fun decorateLiveNotification(
    context: Context,
    extras: Bundle,
    phase: String,
    shortText: String,
    title: String,
    detail: String,
  ) = Unit
}
