package cn.yuxiaoqiu.meridian.live

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import cn.yuxiaoqiu.meridian.LiveUpdateBridge
import java.util.concurrent.Executors

/**
 * Handles Live Update & approval banner button taps strictly in the background
 * without launching [cn.yuxiaoqiu.meridian.MainActivity] or stealing foreground
 * focus from whatever app is currently on screen.
 */
class ApprovalActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val action = intent.action ?: return
    val pendingResult = goAsync()
    val appContext = context.applicationContext

    when (action) {
      ACTION_RESOLVE_APPROVAL -> {
        val approvalId = intent.getStringExtra(EXTRA_APPROVAL_ID)
        val decision = intent.getStringExtra(EXTRA_DECISION)
        if (approvalId.isNullOrEmpty() || decision.isNullOrEmpty()) {
          pendingResult.finish()
          return
        }
        // Dismiss immediately for snappy feedback while JNI settles the Rust waiter.
        LiveUpdateManager.dismissApprovalPrompt(appContext, approvalId)
        executor.execute {
          try {
            LiveUpdateBridge.nativeResolveApproval(approvalId, decision)
          } finally {
            pendingResult.finish()
          }
        }
      }

      ACTION_STOP_CONVERSATION -> {
        val conversationId = intent.getStringExtra(EXTRA_CONVERSATION_ID)
        if (conversationId.isNullOrEmpty()) {
          pendingResult.finish()
          return
        }
        executor.execute {
          try {
            LiveUpdateBridge.nativeStopConversation(conversationId)
          } finally {
            pendingResult.finish()
          }
        }
      }

      else -> pendingResult.finish()
    }
  }

  companion object {
    const val ACTION_RESOLVE_APPROVAL = "cn.yuxiaoqiu.meridian.action.RESOLVE_APPROVAL"
    const val ACTION_STOP_CONVERSATION = "cn.yuxiaoqiu.meridian.action.STOP_CONVERSATION"
    const val EXTRA_APPROVAL_ID = "approval_id"
    const val EXTRA_DECISION = "decision"
    const val EXTRA_CONVERSATION_ID = "conversation_id"

    private val executor = Executors.newSingleThreadExecutor()
  }
}
