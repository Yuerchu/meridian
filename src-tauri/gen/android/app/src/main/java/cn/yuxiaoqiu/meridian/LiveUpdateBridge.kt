package cn.yuxiaoqiu.meridian

import android.content.Context
import cn.yuxiaoqiu.meridian.live.LiveUpdateManager

/**
 * Static JNI entry points between Rust (`src-tauri/src/live_updates.rs`,
 * `src-tauri/src/android_bridge.rs`) and Android Live Updates.
 */
object LiveUpdateBridge {
  @JvmStatic
  external fun nativeResolveApproval(approvalId: String, action: String)

  @JvmStatic
  external fun nativeStopConversation(conversationId: String)

  @JvmStatic
  fun updateLiveStatus(
    context: Context,
    conversationId: String,
    phase: String,
    shortText: String,
    title: String,
    detail: String,
    stepIndex: Int,
  ) {
    LiveUpdateManager.updateLiveStatus(
      context = context,
      conversationId = conversationId,
      phase = phase,
      shortText = shortText,
      title = title,
      detail = detail,
      stepIndex = stepIndex,
    )
  }

  @JvmStatic
  fun showApprovalPrompt(
    context: Context,
    approvalId: String,
    conversationId: String,
    toolName: String,
    title: String,
    detail: String,
    secondaryAction: String,
  ) {
    LiveUpdateManager.showApprovalPrompt(
      context = context,
      approvalId = approvalId,
      conversationId = conversationId,
      toolName = toolName,
      title = title,
      detail = detail,
      secondaryAction = secondaryAction,
    )
  }

  @JvmStatic
  fun dismissApprovalPrompt(context: Context, approvalId: String) {
    LiveUpdateManager.dismissApprovalPrompt(context, approvalId)
  }

  @JvmStatic
  fun endLiveSession(context: Context) {
    LiveUpdateManager.endLiveSession(context)
  }

  @JvmStatic
  fun canPostPromotedNotifications(context: Context): Boolean =
    LiveUpdateManager.canPostPromotedNotifications(context)

  @JvmStatic
  fun openPromotedNotificationSettings(context: Context) {
    LiveUpdateManager.openPromotedNotificationSettings(context)
  }
}
