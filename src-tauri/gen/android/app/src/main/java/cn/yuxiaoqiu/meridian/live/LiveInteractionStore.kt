package cn.yuxiaoqiu.meridian.live

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONObject

data class AskOptionItem(
  val label: String,
  val description: String?,
)

data class AskQuestionItem(
  val id: String,
  val question: String,
  val options: List<AskOptionItem>,
  val multiSelect: Boolean,
  val required: Boolean,
  val acceptsText: Boolean,
)

data class ApprovalPromptPayload(
  val approvalId: String,
  val conversationId: String,
  val kind: String, // "question" | "mode_transition" | "tool_approval"
  val toolName: String,
  val friendlyName: String,
  val title: String,
  val detail: String,
  val secondaryAction: String, // "enable_auto_review" | "yolo" | "none"
  val reviewerRationale: String?,
  val isEscalation: Boolean,
  val rawArguments: String,
  val questions: List<AskQuestionItem>,
) {
  companion object {
    fun fromJson(raw: String): ApprovalPromptPayload? {
      return try {
        val obj = JSONObject(raw)
        val questionsArr = obj.optJSONArray("questions")
        val questions = buildList {
          if (questionsArr != null) {
            for (i in 0 until questionsArr.length()) {
              val q = questionsArr.optJSONObject(i) ?: continue
              val optsArr = q.optJSONArray("options")
              val opts = buildList {
                if (optsArr != null) {
                  for (j in 0 until optsArr.length()) {
                    val o = optsArr.optJSONObject(j) ?: continue
                    val label = o.optString("label", "").trim()
                    if (label.isEmpty()) continue
                    val desc = o.optString("description", "").trim().ifEmpty { null }
                    add(AskOptionItem(label = label, description = desc))
                  }
                }
              }
              add(
                AskQuestionItem(
                  id = q.optString("id", "question_$i").ifBlank { "question_$i" },
                  question = q.optString("question", "").trim(),
                  options = opts,
                  multiSelect = q.optBoolean("multi_select", false),
                  required = q.optBoolean("required", false),
                  acceptsText = q.optBoolean("accepts_text", true),
                ),
              )
            }
          }
        }
        val rationale = if (obj.isNull("reviewer_rationale")) {
          null
        } else {
          obj.optString("reviewer_rationale", "").trim().ifEmpty { null }
        }
        ApprovalPromptPayload(
          approvalId = obj.getString("approval_id"),
          conversationId = obj.optString("conversation_id", ""),
          kind = obj.optString("kind", "tool_approval"),
          toolName = obj.optString("tool_name", ""),
          friendlyName = obj.optString("friendly_name", ""),
          title = obj.optString("title", ""),
          detail = obj.optString("detail", ""),
          secondaryAction = obj.optString("secondary_action", "none"),
          reviewerRationale = rationale,
          isEscalation = obj.optBoolean("is_escalation", false),
          rawArguments = obj.optString("raw_arguments", "{}"),
          questions = questions,
        )
      } catch (_: Throwable) {
        null
      }
    }
  }
}

data class LiveStatusSnapshot(
  val conversationId: String,
  val phase: String,
  val shortText: String,
  val title: String,
  val detail: String,
  val stepIndex: Int,
)

/**
 * Shared reactive state bridge between Rust Live Updates JNI pushes,
 * [LiveUpdateManager], and the translucent [QuickInteractActivity] overlay.
 */
object LiveInteractionStore {
  @Volatile
  var isMainActivityForeground: Boolean = false

  private val _liveStatus = MutableStateFlow<LiveStatusSnapshot?>(null)
  val liveStatus: StateFlow<LiveStatusSnapshot?> = _liveStatus.asStateFlow()

  private val _pendingPrompts = MutableStateFlow<List<ApprovalPromptPayload>>(emptyList())
  val pendingPrompts: StateFlow<List<ApprovalPromptPayload>> = _pendingPrompts.asStateFlow()

  fun updateLiveStatus(snapshot: LiveStatusSnapshot) {
    _liveStatus.value = snapshot
  }

  fun upsertPrompt(prompt: ApprovalPromptPayload) {
    val current = _pendingPrompts.value.filterNot { it.approvalId == prompt.approvalId }
    _pendingPrompts.value = current + prompt
  }

  fun removePrompt(approvalId: String?) {
    if (approvalId == null) {
      _pendingPrompts.value = emptyList()
    } else {
      _pendingPrompts.value = _pendingPrompts.value.filterNot { it.approvalId == approvalId }
    }
  }

  fun latestPrompt(): ApprovalPromptPayload? = _pendingPrompts.value.lastOrNull()

  fun findPrompt(approvalId: String?): ApprovalPromptPayload? {
    if (approvalId.isNullOrEmpty()) return latestPrompt()
    return _pendingPrompts.value.firstOrNull { it.approvalId == approvalId } ?: latestPrompt()
  }

  fun clearAll() {
    _liveStatus.value = null
    _pendingPrompts.value = emptyList()
  }
}
