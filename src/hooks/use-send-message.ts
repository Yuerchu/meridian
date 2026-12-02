import { useCallback, useEffect, useRef } from 'react'
import { api } from '@/api'
import i18n from '@/i18n'
import { useConversationStore } from '@/stores/conversation-store'
import { buildMessageContent } from '@/lib/message-content'
import type { AttachedFile } from '@/components/chat/input-bar'
import type { ChatMode, MessageViewModel, ThinkingLevel } from '@/types'
import type { WorkspaceReferenceRequest } from '@/types'
import { extractComposerReferences, selectExistingReferences } from '@/lib/composer-intent'
import { useReferenceProbe } from '@/hooks/use-reference-probe'

/** The toolbar's answer to "how should this turn be sent", read at send time. */
export interface SendOptions {
  streaming: boolean
  selectedAssistantId: string | null
  selectedModelId: string | null
  selectedProviderId: string | null
  thinkingLevel: ThinkingLevel
  fastMode: boolean
  mode: ChatMode
}

export interface SendMessage {
  /**
   * @param text  `null` asks again without new wording: a regeneration with
   *   `replaces`, a continuation from the head without it.
   * @param replaces  Id of the message the new one is a sibling of.
   */
  sendMessage: (
    text: string | null,
    addUserBubble: boolean,
    files?: AttachedFile[],
    replaces?: string,
    voice?: boolean,
    contextRefs?: WorkspaceReferenceRequest[],
    conversationRefs?: string[],
  ) => Promise<void>
  /** Says something to the run already going; false when nobody was reading. */
  steerMessage: (text: string) => Promise<boolean>
  handleRegenerate: (messageId: string) => void
  /** Ask again from where the conversation stands, adding no message. */
  handleContinue: () => void
  handleEdit: (id: string, content: string) => void
  handleVoiceSend: (text: string) => void
}

/** The empty row a request that failed left open: no text, no reasoning, no
 *  calls. The backend's test also needs the turn to be recorded as failed;
 *  this side only removes the bubble, and the reload on stop is the truth. */
function isUnansweredRow(m: MessageViewModel): boolean {
  return m.role === 'assistant' && m.content === '' && !m.reasoning_content && !m.tool_calls?.length
}

/**
 * The user's words on screen before any row exists for them.
 *
 * The id is temporary and the reload that follows the turn replaces the whole
 * list, so nothing here has to match what the backend will write — only to read
 * as what was typed.
 */
function appendTempUser(conversationId: string, content: string, now: number) {
  useConversationStore.setState((state) => {
    const session = state.sessions[conversationId]
    if (!session) return state
    return {
      sessions: {
        ...state.sessions,
        [conversationId]: {
          ...session,
          messages: [
            ...session.messages,
            {
              id: `temp-user-${now}`,
              conversation_id: conversationId,
              role: 'user' as const,
              content,
              provider_id: null,
              model_id: null,
              input_tokens: null,
              output_tokens: null,
              cache_read_tokens: null,
              cache_write_tokens: null,
              provider_name: null,
              tool_calls: null,
              tool_call_id: null,
              sort_order: session.messages.length,
              created_at: now,
              reasoning_content: null,
              rating: null,
              is_compact_summary: false,
              sender_id: null,
              parent_id: null,
              compact_anchor_id: null,
              source: null,
              turn_id: null,
              tool_outcome: null,
              auto_review: null,
              tool_diffs: null,
              context_items: [],
              tool_media: [],
              ttft_ms: null,
              generation_ms: null,
            },
          ],
        },
      },
    }
  })
}

/**
 * Sending a turn, and the three ways of re-sending one.
 *
 * The optimistic bookkeeping lives here too: the user's bubble appears before
 * the backend has acknowledged anything, and a replaced answer disappears
 * before its successor starts arriving. Both are undone by the reload that
 * follows a failure.
 */
export function useSendMessage(conversationId: string, opts: SendOptions): SendMessage {
  const storeBeginTurn = useConversationStore((s) => s.beginTurn)
  const storeAbortTurn = useConversationStore((s) => s.abortTurn)
  const storeLoadMessages = useConversationStore((s) => s.loadMessages)
  const storeSetError = useConversationStore((s) => s.setError)
  const submittingRef = useRef(false)
  const probeReference = useReferenceProbe(conversationId)
  // A hosted session's turn runs in another process or remote platform, so it
  // goes to another command. Everything either side of that — the optimistic
  // bubble, the turn id, the abort path — is the same.
  const conversationAgentKind = useConversationStore(
    (s) => s.conversations.find((c) => c.id === conversationId)?.agent_kind ?? null,
  )
  const isAcpHosted = conversationAgentKind === 'claude_code'
  const isRemoteAgent = conversationAgentKind === 'remote_agent'
  const isHosted = isAcpHosted || isRemoteAgent

  const { streaming, selectedAssistantId, selectedModelId, selectedProviderId, thinkingLevel, fastMode, mode } = opts

  const sendMessage = useCallback(
    async (
      text: string | null,
      addUserBubble: boolean,
      files?: AttachedFile[],
      replaces?: string,
      voice?: boolean,
      contextRefs: WorkspaceReferenceRequest[] = [],
      conversationRefs: string[] = [],
    ) => {
      // A null message asks again without new words: with `replaces` it
      // regenerates that answer, without it it continues from the head.
      const nothing = text !== null && !text.trim() && !files?.length
      if (nothing || streaming || submittingRef.current) return
      // Regenerating and editing rewrite history and ask again from a point in
      // it. A hosted session's history lives in the adapter's process, not
      // here, so re-asking would send the question to an agent that still
      // remembers having answered it. Refused rather than half-done.
      if (isHosted && (text === null || replaces)) {
        storeSetError(conversationId, i18n.t('chat.error.hostedCannotRewrite'))
        return
      }
      submittingRef.current = true
      // Minted here, not by the backend, and handed to it. The composer locks on
      // this line; the backend's first event is several awaits away. Anything
      // arriving in between — most of all the previous turn's stop, which can be
      // delivered after its rejection has already unlocked the composer — has to
      // be measurable against an id that already exists.
      const turnId = crypto.randomUUID()
      storeBeginTurn(conversationId, turnId)
      const now = Date.now()

      let messageContent = text
      if (text !== null && files && files.length > 0) {
        try {
          messageContent = await buildMessageContent(conversationId, text, files)
        } catch (err) {
          storeAbortTurn(conversationId, turnId, String(err))
          submittingRef.current = false
          return
        }
      }

      // Drop the version being replaced before the new one starts arriving. It is
      // still on screen at this point, and everything after it on the path is its
      // descendant, so without this the old answer sits above the new one as it
      // streams in. The rows survive in the database; the reload on stop brings
      // back whatever the active path turns out to be, and the catch below
      // restores them if the request never lands.
      if (replaces) {
        useConversationStore.setState((state) => {
          const session = state.sessions[conversationId]
          if (!session) return state
          const idx = session.messages.findIndex((m) => m.id === replaces)
          if (idx < 0) return state
          return {
            sessions: {
              ...state.sessions,
              [conversationId]: { ...session, messages: session.messages.slice(0, idx) },
            },
          }
        })
      }

      // Continuing: the backend takes back the empty row a failed request left
      // at the head (`retract_failed_head`), so the bubble for it goes now
      // rather than sitting above the new answer until the reload on stop.
      if (text === null && !replaces) {
        useConversationStore.setState((state) => {
          const session = state.sessions[conversationId]
          const last = session?.messages[session.messages.length - 1]
          if (!session || !last || !isUnansweredRow(last)) return state
          return {
            sessions: {
              ...state.sessions,
              [conversationId]: { ...session, messages: session.messages.slice(0, -1) },
            },
          }
        })
      }

      if (addUserBubble && messageContent !== null) {
        appendTempUser(conversationId, messageContent, now)
      }

      // The toolbar's model, thinking tier and mode are all this app's own
      // settings and mean nothing to an adapter that picks its own; sending
      // them would suggest they had an effect.
      const dispatched = isRemoteAgent
        ? api.remoteAgents.sendPrompt({
            conversation_id: conversationId,
            message: messageContent ?? '',
            turn_id: turnId,
          })
        : isAcpHosted
          ? api.acp.sendPrompt({
              conversation_id: conversationId,
              message: messageContent ?? '',
              turn_id: turnId,
              context_refs: contextRefs ?? null,
              conversation_refs: conversationRefs,
            })
          : api.chat.start({
              conversation_id: conversationId,
              message: messageContent,
              turn_id: turnId,
              replaces: replaces ?? null,
              model_override: selectedModelId,
              provider_override: selectedProviderId,
              thinking_level: thinkingLevel !== 'default' ? thinkingLevel : null,
              assistant_id: selectedAssistantId,
              fast: fastMode ? true : null,
              mode,
              voice: voice ? true : null,
              context_refs: contextRefs,
              // An edit deliberately sends none: the backend copies the frozen
              // conversation items off the message being replaced instead, so
              // the replayed question keeps exactly what it was asked about.
              conversation_refs: conversationRefs,
            })

      dispatched.catch((err) => {
        // Message and all, by id: a rejection can land after the user has given
        // up and resent, and it must neither unlock the composer on the turn
        // that replaced it nor report its failure against it.
        storeAbortTurn(conversationId, turnId, String(err))
        submittingRef.current = false
        storeLoadMessages(conversationId)
      })
    },
    [
      conversationId,
      streaming,
      isHosted,
      isAcpHosted,
      isRemoteAgent,
      selectedModelId,
      selectedProviderId,
      thinkingLevel,
      fastMode,
      mode,
      selectedAssistantId,
      storeBeginTurn,
      storeAbortTurn,
      storeLoadMessages,
      storeSetError,
    ],
  )

  /**
   * Say something to a run that is already going.
   *
   * Not a turn, and so not `sendMessage`: it starts nothing, takes no lease and
   * leaves `submittingRef`, the streaming flag and the assistant bubble exactly
   * where they were. The backend drops the text into the run's inbox and the
   * loop takes it between rounds.
   *
   * The bubble waits for the answer rather than going up first. A refusal means
   * nobody was reading — the run had already stopped — and the backend
   * deliberately writes nothing in that case, so a bubble put up optimistically
   * would be a message on screen that exists nowhere and will not come back
   * after a reload. The round trip is local and the text stays in the field
   * until it lands, which is what makes resending it a matter of pressing Enter
   * again.
   */
  const steerMessage = useCallback(
    async (text: string) => {
      const trimmed = text.trim()
      if (!trimmed) return false
      try {
        await api.subAgents.steer({ conversation_id: conversationId, text: trimmed })
      } catch (err) {
        storeSetError(conversationId, String(err))
        return false
      }
      storeSetError(conversationId, null)
      appendTempUser(conversationId, trimmed, Date.now())
      return true
    },
    [conversationId, storeSetError],
  )

  // Reset submittingRef when streaming ends
  useEffect(() => {
    if (!streaming) {
      submittingRef.current = false
    }
  }, [streaming])

  // Adds an answer beside the existing one instead of destroying it. This used
  // to delete the question and everything after it, then re-send — the old
  // answer was simply gone.
  const handleRegenerate = useCallback(
    (messageId: string) => {
      sendMessage(null, false, undefined, messageId)
    },
    [sendMessage],
  )

  // After a request failed: send the history as it stands again. Every round
  // the turn finished stays, and nothing new is written into the history —
  // where typing "continue" would add a message for every failure.
  const handleContinue = useCallback(() => {
    sendMessage(null, false)
  }, [sendMessage])

  // Editing forks rather than overwrites: the question is re-asked as a sibling
  // of the original and answered fresh, leaving the old wording and its answer
  // reachable through the pager.
  const handleEdit = useCallback(
    (id: string, content: string) => {
      // Re-asked from the edited wording, so the mentions are resolved against
      // the workspace again rather than copied: the edit may have added one,
      // and a token that is only prose must not become a path here either.
      void selectExistingReferences(extractComposerReferences(content), probeReference)
        .then((refs) => sendMessage(content, true, undefined, id, undefined, refs))
        .catch((error) => storeSetError(conversationId, String(error)))
    },
    [conversationId, probeReference, sendMessage, storeSetError],
  )

  // Voice input sends directly, bypassing the textarea and any attachments.
  const handleVoiceSend = useCallback(
    (text: string) => {
      if (text.trim()) sendMessage(text, true, undefined, undefined, true)
    },
    [sendMessage],
  )

  return { sendMessage, steerMessage, handleRegenerate, handleContinue, handleEdit, handleVoiceSend }
}
