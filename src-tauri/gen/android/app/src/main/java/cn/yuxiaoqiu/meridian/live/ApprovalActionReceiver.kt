package cn.yuxiaoqiu.meridian.live

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.RemoteInput
import cn.yuxiaoqiu.meridian.LiveUpdateBridge
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * Handles Live Update & approval/question banner actions strictly in the
 * background without launching [cn.yuxiaoqiu.meridian.MainActivity] or stealing
 * foreground focus from whatever app is currently on screen.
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
        LiveUpdateManager.dismissApprovalPrompt(appContext, approvalId)
        executor.execute {
          try {
            LiveUpdateBridge.nativeResolveApproval(approvalId, decision)
          } finally {
            pendingResult.finish()
          }
        }
      }

      ACTION_REPLY_QUESTION -> {
        val approvalId = intent.getStringExtra(EXTRA_APPROVAL_ID)
        val questionId = intent.getStringExtra(EXTRA_QUESTION_ID)
        val replyText = RemoteInput.getResultsFromIntent(intent)
          ?.getCharSequence(KEY_DIRECT_REPLY)
          ?.toString()
          ?.trim()
        if (approvalId.isNullOrEmpty() || questionId.isNullOrEmpty() || replyText.isNullOrEmpty()) {
          pendingResult.finish()
          return
        }
        val responseJson = JSONObject().put(questionId, replyText).toString()
        LiveUpdateManager.dismissApprovalPrompt(appContext, approvalId)
        executor.execute {
          try {
            LiveUpdateBridge.nativeRespondApproval(approvalId, responseJson)
          } finally {
            pendingResult.finish()
          }
        }
      }

      ACTION_SELECT_QUESTION_OPTION -> {
        val approvalId = intent.getStringExtra(EXTRA_APPROVAL_ID)
        val questionId = intent.getStringExtra(EXTRA_QUESTION_ID)
        val optionLabel = intent.getStringExtra(EXTRA_OPTION_LABEL)
        if (approvalId.isNullOrEmpty() || questionId.isNullOrEmpty() || optionLabel.isNullOrEmpty()) {
          pendingResult.finish()
          return
        }
        val responseJson = JSONObject().put(questionId, optionLabel).toString()
        LiveUpdateManager.dismissApprovalPrompt(appContext, approvalId)
        executor.execute {
          try {
            LiveUpdateBridge.nativeRespondApproval(approvalId, responseJson)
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
    const val ACTION_REPLY_QUESTION = "cn.yuxiaoqiu.meridian.action.REPLY_QUESTION"
    const val ACTION_SELECT_QUESTION_OPTION = "cn.yuxiaoqiu.meridian.action.SELECT_QUESTION_OPTION"
    const val ACTION_STOP_CONVERSATION = "cn.yuxiaoqiu.meridian.action.STOP_CONVERSATION"

    const val KEY_DIRECT_REPLY = "key_direct_reply"
    const val EXTRA_APPROVAL_ID = "approval_id"
    const val EXTRA_DECISION = "decision"
    const val EXTRA_QUESTION_ID = "question_id"
    const val EXTRA_OPTION_LABEL = "option_label"
    const val EXTRA_CONVERSATION_ID = "conversation_id"

    private val executor = Executors.newSingleThreadExecutor()
  }
}
