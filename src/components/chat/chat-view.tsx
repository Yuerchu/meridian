import { memo, useEffect, useState, useCallback, useMemo, useRef, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { DropZone } from 'react-aria-components'
import type { DropItem } from 'react-aria-components'
import { TagGroup, Tag } from '@/components/yuerchu-ui/components/tag-group/tag-group'
import './chat-view.css'
import { Info, Messages } from '@keyline-icons/react/two-tone'
import { acceptsConversationDrop, CONVERSATION_DRAG_TYPE } from '@/components/layout/sidebar-dnd'
import { EmptyState } from '@/components/yuerchu-ui/components/empty-state/empty-state'
import { api } from '@/api'
import { ChatTranscript } from './chat-transcript'
import { CompactedRegion } from './compacted-region'
import { SubAgentSheetProvider } from './sub-agent-sheet'
import { TranscriptStatus } from './transcript-status'
import { ErrorAlert } from '@/components/ui/error-alert'
import { AcpNoticeActionsContext, type AcpNoticeActions } from './acp-notice-actions'
import { placeNotices } from '@/lib/acp-notices'
import { useTurns } from '@/hooks/use-turns'
import { targetApproval, useTranscriptHotkeys } from '@/hooks/use-transcript-hotkeys'
import { InputBar, type AttachedFile } from './input-bar'
import { PromptQueue } from './prompt-queue'
import { usePromptQueue } from '@/hooks/use-prompt-queue'
import { useBackgroundTasks } from '@/hooks/use-background-tasks'
import { useSenderNames } from '@/hooks/use-sender-names'
import { useTurnSettings } from '@/hooks/use-turn-settings'
import { useSendMessage } from '@/hooks/use-send-message'
import { useContextInfo } from '@/hooks/use-context-info'
import { useProjectBranch } from '@/hooks/use-project-branch'
import { useConfirm } from '@/hooks/use-confirm'
import { usePlatform } from '@/hooks/use-platform'
import { useReferenceProbe } from '@/hooks/use-reference-probe'
import { useComposerDraft, type ComposerConversationRef, type ComposerDraftState } from '@/hooks/use-composer-draft'
import { useConversationStore } from '@/stores/conversation-store'
import { parseComposerIntent, selectExistingReferences } from '@/lib/composer-intent'
import { findComposerCommand } from '@/lib/composer-commands'
import { buildMessageContent } from '@/lib/message-content'
import { allowedEfforts } from '@/lib/thinking'
import { visibleSettingsTabs, type SettingsTab } from '@/components/settings/tabs'
import { isRemote } from '@/lib/transport'
import type {
  AcpSessionNoticeInfoResponse,
  ChatMode,
  MessageRating,
  MessageViewModel,
  ThinkingLevel,
  WorkspaceReferenceRequest,
} from '@/types'
import { StarterPrompts } from './empty-state'
import type { InitialTurnDraft } from './conversation-draft'
import { titleIfTruncated } from '@/lib/truncation'

// Stable identity for the empty case: `?? []` would hand useTurns a new array on
// every render of a conversation whose session has not been created yet.
const NO_MESSAGES: MessageViewModel[] = []
const NO_NOTICES: AcpSessionNoticeInfoResponse[] = []

interface ShellSubmission {
  draft: string
  command: string
  turnId: string
}

function ChatViewInner({
  conversationId,
  initialDraft,
  onInitialDraftConsumed,
  onCreate,
  onOpenSettingsTab,
  isFocusedPane = true,
  isMultiPane = false,
  useExternalDropZone = false,
  onExternalConversationCiteRef,
}: {
  conversationId: string
  initialDraft?: InitialTurnDraft | null
  onInitialDraftConsumed?: () => void
  onCreate?: () => void | Promise<void>
  onOpenSettingsTab?: (tab: SettingsTab) => void
  isFocusedPane?: boolean
  isMultiPane?: boolean
  useExternalDropZone?: boolean
  onExternalConversationCiteRef?: RefObject<((conversationId: string) => void) | null>
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const session = useConversationStore((s) => s.sessions[conversationId])
  const storeEnsureSession = useConversationStore((s) => s.ensureSession)
  const storeLoadMessages = useConversationStore((s) => s.loadMessages)
  const storeLoadActiveTodos = useConversationStore((s) => s.loadActiveTodos)
  const storeSetError = useConversationStore((s) => s.setError)
  const storeSetClipboardError = useConversationStore((s) => s.setClipboardError)
  const storeSetCompacting = useConversationStore((s) => s.setCompacting)
  const storeBeginShellCommand = useConversationStore((s) => s.beginShellCommand)
  const storeAbortShellCommand = useConversationStore((s) => s.abortShellCommand)
  const storeFinishShellCommand = useConversationStore((s) => s.finishShellCommand)
  const isArchivedChannel = useConversationStore((s) => {
    const conv = s.conversations.find((c) => c.id === conversationId)
    const project = conv?.project_id ? s.projects.find((p) => p.id === conv.project_id) : undefined
    return project?.source_type === 'channel_direct' || project?.source_type === 'channel_group'
  })
  // A local project with a folder is the only kind `workspace_git_status`
  // answers for; an archived channel project has no folder and a plain chat no project.
  // The folder itself, not whether there is one: moving the conversation to
  // another project keeps its id and changes the repository.
  const projectFolder = useConversationStore((s) => {
    const conv = s.conversations.find((c) => c.id === conversationId)
    const project = conv?.project_id ? s.projects.find((p) => p.id === conv.project_id) : undefined
    return project?.source_type === 'local' ? project.path : null
  })
  const conversationAgentKind = useConversationStore(
    (s) => s.conversations.find((c) => c.id === conversationId)?.agent_kind ?? null,
  )
  const isAcpAgent = conversationAgentKind === 'acp'
  const isRemoteAgent = conversationAgentKind === 'remote_agent'
  const isHostedAgent = isAcpAgent || isRemoteAgent

  const messages = session?.messages ?? NO_MESSAGES
  const streaming = session?.streaming ?? false
  const shellTurnId = session?.activeShellTurnId ?? null
  const compacting = session?.compacting ?? false
  const error = session?.error ?? null
  const loadError = session?.loadError ?? null
  const todosError = session?.todosError ?? null
  const redactionNotice = session?.redactionNotice ?? null
  const acpNotices = session?.acpNotices ?? NO_NOTICES
  const activeTodos = session?.activeTodos ?? null

  const [input, setInput] = useState('')
  const [commandPending, setCommandPending] = useState(false)
  const commandPendingRef = useRef(false)
  const shellSubmittingRef = useRef(false)
  // Submission waits on the workspace probes that decide which `@` tokens are
  // references. Without this a second Enter during that window sends the same
  // draft twice: the field is still full, and `sendMessage`'s own lock is not
  // taken until after the probes come back.
  const referenceResolvingRef = useRef(false)
  // A negative snapshot is not proof that the backend never accepted an
  // invoke whose response was lost. Keep that submission's idempotency key so
  // restoring or manually retyping the exact command cannot mint a new turn.
  const shellRetriesRef = useRef<ShellSubmission[]>([])
  const [attachedFiles, setAttachedFiles] = useState<AttachedFile[]>([])
  /** Conversations dragged in from the sidebar, pending on the next message. */
  const [conversationRefs, setConversationRefs] = useState<ComposerConversationRef[]>([])
  // The draft fields above are kept in the database so a switch of
  // conversation or a crash does not take it. Every send path empties the
  // text, which is what writes the cleared draft at once.
  const restoreDraft = useCallback((restored: ComposerDraftState) => {
    setInput(restored.text)
    setAttachedFiles(restored.attachedFiles)
    setConversationRefs(restored.conversationRefs)
  }, [])
  const composerDraft = useComposerDraft(conversationId, { text: input, attachedFiles, conversationRefs }, restoreDraft)
  const settings = useTurnSettings(conversationId, initialDraft?.settings)
  const probeReference = useReferenceProbe(conversationId)
  const platform = usePlatform()
  // Only an archived channel conversation has more than one speaker; a desktop
  // row has no sender id to look up. Keyed on who is actually in the transcript
  // so a newcomer's first message fetches their nickname, and nothing else does.
  const speakerKey = useMemo(() => {
    if (!isArchivedChannel) return null
    const ids = new Set<number>()
    for (const m of messages) {
      if (m.sender_id != null) ids.add(m.sender_id)
    }
    return [...ids].sort((a, b) => a - b).join(',')
  }, [isArchivedChannel, messages])
  const senderNames = useSenderNames(speakerKey)
  const { t } = useTranslation()
  const { confirm, confirmDialog } = useConfirm()

  const clearShellRetry = useCallback((turnId: string) => {
    shellRetriesRef.current = shellRetriesRef.current.filter((submission) => submission.turnId !== turnId)
  }, [])

  useEffect(() => {
    const durableTurnIds = new Set(
      messages
        .filter((message) => message.source === 'shell' && message.turn_id)
        .map((message) => message.turn_id as string),
    )
    if (durableTurnIds.size === 0) return

    const completed = shellRetriesRef.current.filter((submission) => durableTurnIds.has(submission.turnId))
    if (completed.length === 0) return
    shellRetriesRef.current = shellRetriesRef.current.filter((submission) => !durableTurnIds.has(submission.turnId))
    // A later reload may discover the row after an earlier negative check
    // restored the draft. Remove only that unchanged restored value; never
    // overwrite text the user entered while the request was in doubt.
    setInput((current) => (completed.some((submission) => submission.draft === current) ? '' : current))
  }, [messages])

  useEffect(() => {
    storeEnsureSession(conversationId)
    storeLoadMessages(conversationId)
    storeLoadActiveTodos(conversationId)
  }, [conversationId, storeEnsureSession, storeLoadMessages, storeLoadActiveTodos])

  const { sendMessage, steerMessage, handleRegenerate, handleContinue, handleEdit, handleVoiceSend } = useSendMessage(
    conversationId,
    {
      streaming,
      selectedAssistantId: settings.selectedAssistantId,
      selectedModelId: settings.selectedModelId,
      selectedProviderId: settings.selectedProviderId,
      thinkingLevel: settings.thinkingLevel,
      fastMode: settings.fastMode,
      mode: settings.mode,
    },
  )

  // Read at click time rather than closed over, so the button always aims at
  // whatever is running now. Null falls back to "stop this conversation's
  // current turn", which is all a reloaded window knows.
  //
  // A hosted session stops through its own command, though **not because
  // `stop_chat` would miss it** — that used to be the reason given here and it
  // is not true. A hosted turn holds an ordinary lease, so `stop_chat` reaches
  // its cancellation token and `prompt_with` sends `session/cancel` off the
  // back of it. `acp_cancel` is the same act named for what it is, and it does
  // not need the turn id a reloaded window may not have.
  // Each of these used to be fire-and-forget: a refused stop left the turn
  // running with nothing said, and a refused delete or rating was an unhandled
  // rejection the reader never saw. The reason goes where the transcript's
  // other failures go.
  const reportFailure = useCallback(
    (key: string) => (err: unknown) => storeSetError(conversationId, t(key, { error: String(err) })),
    [conversationId, storeSetError, t],
  )

  const handleStop = useCallback(() => {
    const failed = reportFailure('chat.error.stopFailed')
    if (shellTurnId) {
      api.chat.stop({ conversation_id: conversationId, turn_id: shellTurnId }).catch(failed)
      return
    }
    if (isRemoteAgent) {
      api.remoteAgents.stopTurn({ conversation_id: conversationId }).catch(failed)
      return
    }
    if (isAcpAgent) {
      api.acp.stopTurn({ conversation_id: conversationId }).catch(failed)
      return
    }
    const turnId = useConversationStore.getState().sessions[conversationId]?.activeTurnId ?? null
    api.chat.stop({ conversation_id: conversationId, turn_id: compacting && !streaming ? null : turnId }).catch(failed)
  }, [compacting, conversationId, isAcpAgent, isRemoteAgent, reportFailure, shellTurnId, streaming])

  // Incrementally reconcile remote hosted conversation history when opening it.
  useEffect(() => {
    if (!isRemoteAgent) return
    let cancelled = false
    api.remoteAgents
      .fetchHistory({ conversation_id: conversationId })
      .then((report) => {
        if (!cancelled && (report.added_messages > 0 || report.updated_messages > 0)) {
          void storeLoadMessages(conversationId)
        }
      })
      .catch(() => {
        // Non-blocking: local cached transcript remains readable offline.
      })
    return () => {
      cancelled = true
    }
  }, [conversationId, isRemoteAgent, storeLoadMessages])

  const handleDelete = useCallback(
    (id: string) => {
      api.messages.delete({ conversation_id: conversationId, id }).then(() => {
        storeLoadMessages(conversationId)
      }, reportFailure('chat.error.deleteFailed'))
    },
    [conversationId, reportFailure, storeLoadMessages],
  )

  const handleRate = useCallback(
    (id: string, rating: MessageRating | null) => {
      api.messages.updateRating({ id, rating }).then(() => {
        storeLoadMessages(conversationId)
      }, reportFailure('chat.error.rateFailed'))
    },
    [conversationId, reportFailure, storeLoadMessages],
  )

  const handleCompact = useCallback(
    async (instructions?: string) => {
      storeSetError(conversationId, null)
      try {
        await api.conversations.compact({ conversation_id: conversationId, custom_instructions: instructions ?? null })
      } catch (err) {
        storeSetError(conversationId, String(err))
        storeSetCompacting(conversationId, false)
      }
    },
    [conversationId, storeSetError, storeSetCompacting],
  )

  const initialDraftSent = useRef<string | null>(null)

  // Memoised because useTurns keys its work on this array's identity; a fresh
  // filter() on every render would rebuild every turn on every stream chunk.
  const visibleMessages = useMemo(
    () => messages.filter((m) => (m.role === 'user' || m.role === 'assistant') && !m.is_compact_summary),
    [messages],
  )
  const allTurns = useTurns(visibleMessages, streaming, session?.turns, session?.liveTriggers)
  const awaitingApproval = useMemo(() => targetApproval(allTurns) !== null, [allTurns])
  useTranscriptHotkeys(allTurns, isFocusedPane, containerRef)
  // A run that failed says so under itself, from its record, once the reload
  // after it lands. The request that started it was rejected with the same
  // words, and saying them twice — once under the turn, once at the foot of the
  // transcript — reads as two failures.
  const transcriptError = error !== null && allTurns.some((turn) => turn.failure === error) ? null : error
  const compactSummary = messages.find((m) => m.is_compact_summary)
  // The boundary comes from the summary's anchor rather than a stored cursor:
  // once a conversation can branch, one sort_order threshold cannot describe
  // where the summary takes over on every path.
  const compactBoundary = useMemo(() => {
    const anchorId = compactSummary?.compact_anchor_id
    if (!anchorId) return null
    return messages.find((m) => m.id === anchorId)?.sort_order ?? null
  }, [compactSummary?.compact_anchor_id, messages])
  // Split by turn rather than by message: a boundary landing mid-turn used to
  // put the question in the compacted region and its answer in the active one.
  const compactedTurns = compactBoundary != null ? allTurns.filter((t) => t.firstSortOrder < compactBoundary) : []
  const activeTurns = compactBoundary != null ? allTurns.filter((t) => t.firstSortOrder >= compactBoundary) : allTurns
  // A hosted session's incidents, each under its turn where that turn is on
  // this path and after the transcript otherwise. Placed against every turn,
  // compacted ones included, so an incident on a compacted turn is not drawn
  // twice.
  const placedNotices = useMemo(() => placeNotices(acpNotices, allTurns), [acpNotices, allTurns])
  const lastQuestion = allTurns.length > 0 ? (allTurns[allTurns.length - 1].userMessage?.content ?? null) : null
  // What a notice's recommended action does here. `retry` is a new prompt
  // with the same question; `restartAgent` closes the adapter so the next
  // message reopens it and resumes the same session, which is the runtime
  // replacement `new_session` asks for after a lost transport.
  const acpNoticeActions = useMemo<AcpNoticeActions>(
    () => ({
      busy: streaming,
      retry: (text) => {
        void sendMessage(text, true)
      },
      restartAgent: () => {
        void api.acp.closeSession({ conversation_id: conversationId }).catch((err: unknown) => {
          useConversationStore.getState().setError(conversationId, String(err))
        })
      },
    }),
    [streaming, sendMessage, conversationId],
  )
  const compactedCount =
    compactBoundary != null ? visibleMessages.filter((m) => m.sort_order < compactBoundary).length : 0

  const contextInfo = useContextInfo(conversationId, {
    messageCount: messages.length,
    compactBoundary,
    compacting,
  })
  const branch = useProjectBranch(conversationId, projectFolder, streaming || !!shellTurnId)

  // Only a delegated run keeps an inbox open, and only while it is going. The
  // main conversation is unchanged: nothing can be submitted until the answer
  // is finished, because there is nowhere for it to go. Below `contextInfo`,
  // which is where the answer comes from.
  //
  // Named kinds rather than "has one at all". `steer_conversation` appends to
  // `sub_agent_inboxes`, which only a delegated run drains, while `agent_kind`
  // marks every conversation this app did not start on its own behalf — the
  // hook gates' reviews and now hosted Claude Code sessions. Read as a boolean
  // it lets the composer stay live during those and submit into an inbox that
  // does not exist, which comes back as "this run has already finished" on a
  // run that plainly has not.
  const agentKind = contextInfo.status === 'ready' ? contextInfo.reading.agentKind : null
  const steerable = agentKind === 'agent' || agentKind === 'explore'
  const steering = steerable && streaming

  // Everything with a runner behind it, which is a hosted session and an
  // ordinary conversation — but not a delegated run, which has `steerable` and
  // wants it: what is typed there goes straight into the run rather than being
  // stacked up for after it.
  const queueable = !steerable
  const queue = usePromptQueue(conversationId, queueable)
  const background = useBackgroundTasks(conversationId)
  const runningTasks = background.tasks.filter((task) => task.state === 'running')
  const queueing = queueable && streaming

  const executeSlashCommand = useCallback(
    async (name: string, args: string, submittedDraft: string) => {
      if (commandPendingRef.current) {
        storeSetError(conversationId, t('chat.command.busy'))
        return
      }
      const command = findComposerCommand(name, {
        hasConversation: true,
        isHosted: isHostedAgent,
        // Hosted capabilities are dynamic and validated below. Keeping the
        // registry entry visible here lets a manually typed `/fast` receive the
        // adapter's real answer instead of being mistaken for an unknown name.
        supportsFast: isHostedAgent || settings.capabilities?.supports_fast === true,
      })
      if (!command) {
        storeSetError(conversationId, t('chat.command.unknown', { name }))
        return
      }
      const shellActive = useConversationStore.getState().sessions[conversationId]?.activeShellTurnId
      if ((streaming || shellActive) && command.busyPolicy === 'idle-only') {
        storeSetError(conversationId, t('chat.command.busy'))
        return
      }

      commandPendingRef.current = true
      setCommandPending(true)
      storeSetError(conversationId, null)
      const clearSubmittedDraft = () => setInput((current) => (current === submittedDraft ? '' : current))
      try {
        if (command.id === 'help') {
          setInput('/')
          return
        }
        if (command.id === 'new') {
          await onCreate?.()
          clearSubmittedDraft()
          return
        }
        if (command.id === 'settings') {
          const tab = args
            ? visibleSettingsTabs(platform).find((candidate) => candidate.id.toLowerCase() === args.toLowerCase())?.id
            : 'provider'
          if (!tab) {
            storeSetError(conversationId, t('chat.command.invalidArgument', { name: command.name, value: args }))
            return
          }
          onOpenSettingsTab?.(tab)
          clearSubmittedDraft()
          return
        }
        if (command.id === 'compact') {
          await handleCompact(args || undefined)
          clearSubmittedDraft()
          return
        }

        // A missing argument turns the same typeahead from command names to the
        // values that command accepts. It is a picker, not an implicit default.
        if (!args) {
          setInput(`/${command.name} `)
          return
        }

        if (isRemoteAgent) {
          storeSetError(conversationId, t('chat.command.invalidArgument', { name: command.name, value: args }))
          return
        }

        if (isAcpAgent) {
          const options = await api.acp.getSessionConfig({ conversation_id: conversationId })
          const option = options.find((candidate) => {
            if (command.id === 'thinking') return candidate.id === 'effort' || candidate.category === 'thought_level'
            return candidate.id === command.id || candidate.category === command.id
          })
          const values = option && 'options' in option && Array.isArray(option.options) ? option.options : []
          const selected = values.find((value) => value.value.toLowerCase() === args.toLowerCase())
          if (!option || !selected) {
            storeSetError(conversationId, t('chat.command.invalidArgument', { name: command.name, value: args }))
            return
          }
          await api.acp.setSessionConfig({
            conversation_id: conversationId,
            config_id: option.id,
            value: selected.value,
          })
          clearSubmittedDraft()
          return
        }

        if (command.id === 'model') {
          const providerId = settings.selectedProviderId
          if (!providerId) {
            storeSetError(conversationId, t('chat.command.invalidArgument', { name: command.name, value: args }))
            return
          }
          const models = await api.providers.listModels({ provider_id: providerId, fetch_policy: 'cache_first' })
          const model = models.find(
            (candidate) =>
              candidate.id.toLowerCase() === args.toLowerCase() || candidate.name.toLowerCase() === args.toLowerCase(),
          )
          if (!model) {
            storeSetError(conversationId, t('chat.command.invalidArgument', { name: command.name, value: args }))
            return
          }
          settings.onSelectModel(model.id, providerId)
        } else if (command.id === 'thinking') {
          if (settings.capabilitiesError) {
            storeSetError(conversationId, settings.capabilitiesError)
            return
          }
          const values: ThinkingLevel[] = [
            'default',
            ...(settings.capabilities?.supports_thinking_off === true ? (['off'] as ThinkingLevel[]) : []),
            ...allowedEfforts(settings.capabilities),
          ]
          const value = values.find((candidate) => candidate === args.toLowerCase())
          if (!value) {
            storeSetError(conversationId, t('chat.command.invalidArgument', { name: command.name, value: args }))
            return
          }
          settings.onSelectThinkingLevel(value)
        } else if (command.id === 'mode') {
          const value = args.toLowerCase()
          if (value !== 'work' && value !== 'plan') {
            storeSetError(conversationId, t('chat.command.invalidArgument', { name: command.name, value: args }))
            return
          }
          settings.onSelectMode(value as ChatMode)
        } else if (command.id === 'fast') {
          const value = args.toLowerCase()
          if (value !== 'on' && value !== 'off') {
            storeSetError(conversationId, t('chat.command.invalidArgument', { name: command.name, value: args }))
            return
          }
          settings.onToggleFast(value === 'on')
        }
        clearSubmittedDraft()
      } finally {
        commandPendingRef.current = false
        setCommandPending(false)
      }
    },
    [
      conversationId,
      handleCompact,
      isAcpAgent,
      isRemoteAgent,
      isHostedAgent,
      onCreate,
      onOpenSettingsTab,
      platform,
      settings,
      storeSetError,
      streaming,
      t,
    ],
  )

  const executeShellCommand = useCallback(
    async (command: string, originalDraft: string) => {
      if (!command) {
        storeSetError(conversationId, t('chat.shell.empty'))
        return
      }
      const activeShellTurn = useConversationStore.getState().sessions[conversationId]?.activeShellTurnId
      if (streaming || activeShellTurn || commandPendingRef.current || shellSubmittingRef.current) {
        storeSetError(conversationId, t('chat.shell.busy'))
        return
      }

      shellSubmittingRef.current = true
      let turnId: string | null = null
      try {
        if (!isRemote && (platform ?? (await api.platform.getInfo())) === 'android') {
          storeSetError(conversationId, t('chat.shell.androidUnavailable'))
          return
        }

        const durableTurnIds = new Set(
          (useConversationStore.getState().sessions[conversationId]?.messages ?? [])
            .filter((message) => message.source === 'shell' && message.turn_id)
            .map((message) => message.turn_id as string),
        )
        shellRetriesRef.current = shellRetriesRef.current.filter((submission) => !durableTurnIds.has(submission.turnId))
        let submission = shellRetriesRef.current.find(
          (candidate) => candidate.draft === originalDraft && candidate.command === command,
        )
        if (!submission) {
          submission = { draft: originalDraft, command, turnId: crypto.randomUUID() }
          shellRetriesRef.current.push(submission)
        }
        turnId = submission.turnId
        storeSetError(conversationId, null)
        storeBeginShellCommand(conversationId, turnId)
        setInput((current) => (current === originalDraft ? '' : current))
        let result = await api.userCommands.invoke({
          conversation_id: conversationId,
          command,
          turn_id: turnId,
          retry_without_sandbox: null,
        })
        clearShellRetry(turnId)
        storeFinishShellCommand(result)
        if (result.can_retry_without_sandbox) {
          // Two reasons to offer the host, and they must not read alike: the
          // sandbox refused a command that ran, or the settings that say where
          // it runs could not be read and nothing ran at all.
          const unread = result.status === 'settings_unreadable'
          const approved = await confirm({
            heading: t(unread ? 'chat.shell.unreadableTitle' : 'chat.shell.retryTitle'),
            description: (
              <div data-slot="shell-retry-body" className="m-chat-view__retry">
                <p data-slot="shell-retry-text">{t(unread ? 'chat.shell.unreadableBody' : 'chat.shell.retryBody')}</p>
                <dl data-slot="shell-retry-details" className="m-chat-view__retry-list">
                  <div data-slot="shell-retry-detail">
                    <dt data-slot="shell-retry-detail-label" className="m-chat-view__retry-label">
                      {t('chat.shell.commandLabel')}
                    </dt>
                    <dd data-slot="shell-retry-detail-value" className="m-chat-view__retry-value">
                      {command}
                    </dd>
                  </div>
                  <div data-slot="shell-retry-detail">
                    <dt data-slot="shell-retry-detail-label" className="m-chat-view__retry-label">
                      {t('chat.shell.cwdLabel')}
                    </dt>
                    <dd data-slot="shell-retry-detail-value" className="m-chat-view__retry-value">
                      {result.cwd}
                    </dd>
                  </div>
                  {unread && result.error && (
                    <div data-slot="shell-retry-detail">
                      <dt data-slot="shell-retry-detail-label" className="m-chat-view__retry-label">
                        {t('chat.shell.errorLabel')}
                      </dt>
                      <dd data-slot="shell-retry-detail-value" className="m-chat-view__retry-value">
                        {result.error}
                      </dd>
                    </div>
                  )}
                </dl>
              </div>
            ),
            confirmLabel: t(unread ? 'chat.shell.unreadableConfirm' : 'chat.shell.retryConfirm'),
          })
          if (approved) {
            storeBeginShellCommand(conversationId, turnId)
            result = await api.userCommands.invoke({
              conversation_id: conversationId,
              command,
              turn_id: turnId,
              retry_without_sandbox: true,
            })
            storeFinishShellCommand(result)
          }
        }
        if (result.error && result.status !== 'completed') storeSetError(conversationId, result.error)
      } catch (err) {
        if (!turnId) {
          setInput((current) => current || originalDraft)
          storeSetError(conversationId, String(err))
          return
        }

        // An invoke rejection is ambiguous: the backend may have run the side
        // effect and only lost its reply. Reload under the store's generation
        // guard. The draft becomes runnable again only when a successfully
        // applied snapshot proves that this UUID never acquired a durable
        // shell row. A failed/superseded reload stays in-doubt and keeps the
        // original command out of the composer.
        let confirmedAbsent = false
        try {
          const applied = await storeLoadMessages(conversationId)
          const messages = useConversationStore.getState().sessions[conversationId]?.messages ?? []
          const durable = messages.some((message) => message.source === 'shell' && message.turn_id === turnId)
          if (applied && durable) clearShellRetry(turnId)
          confirmedAbsent = applied && !durable
        } catch {
          // Absence was not established. Retrying under a new UUID could run an
          // already-started command twice, so ambiguity deliberately wins.
        }

        if (confirmedAbsent) {
          storeAbortShellCommand(conversationId, turnId, String(err))
          setInput((current) => current || originalDraft)
        } else {
          storeSetError(conversationId, String(err))
        }
      } finally {
        shellSubmittingRef.current = false
        if (turnId) {
          // The event path also reloads. This is best-effort repair for a lost
          // event/response and must not turn an already-handled command error
          // into an unhandled rejection of its own.
          try {
            await storeLoadMessages(conversationId)
          } catch {
            // The original error (if any) is already visible. A later
            // conversation load rehydrates both the row and the live lease.
          }
        }
      }
    },
    [
      confirm,
      clearShellRetry,
      conversationId,
      platform,
      storeAbortShellCommand,
      storeBeginShellCommand,
      storeFinishShellCommand,
      storeLoadMessages,
      storeSetError,
      streaming,
      t,
    ],
  )

  // The welcome composer becomes this composer after it creates the first
  // conversation. Parse that draft at the same boundary as every later submit
  // so `!` and `/` do not silently turn into ordinary model prompts merely
  // because they were typed on the empty screen.
  useEffect(() => {
    if (!initialDraft || initialDraftSent.current === conversationId) return
    initialDraftSent.current = conversationId
    if (initialDraft.remainingComposer) {
      setInput(initialDraft.remainingComposer.text)
      setAttachedFiles(initialDraft.remainingComposer.attachedFiles)
    }
    onInitialDraftConsumed?.()

    const intent = parseComposerIntent(initialDraft.text)
    const hasPayload = initialDraft.voice || initialDraft.attachedFiles.length > 0
    if (!hasPayload && intent.kind === 'slash') {
      setInput(initialDraft.text)
      void executeSlashCommand(intent.name, intent.args, initialDraft.text).catch((error) =>
        storeSetError(conversationId, String(error)),
      )
      return
    }
    if (!hasPayload && intent.kind === 'shell') {
      setInput(initialDraft.text)
      void executeShellCommand(intent.command, initialDraft.text)
      return
    }

    const text = intent.kind === 'prompt' ? intent.text : initialDraft.text
    const files = initialDraft.attachedFiles.length > 0 ? initialDraft.attachedFiles : undefined
    // The same question the composer asks, on the draft that opened this
    // conversation: a mention the workspace does not hold is prose.
    const references = intent.kind === 'prompt' ? intent.references : []
    void selectExistingReferences(references, probeReference)
      .then((firstReferences) =>
        sendMessage(text, true, files, undefined, initialDraft.voice || undefined, firstReferences),
      )
      .catch((error) => storeSetError(conversationId, String(error)))
  }, [
    conversationId,
    executeShellCommand,
    executeSlashCommand,
    initialDraft,
    onInitialDraftConsumed,
    probeReference,
    sendMessage,
    storeSetError,
  ])

  const citeConversationById = useCallback(
    (id: string) => {
      if (!id) return
      if (id === conversationId) {
        storeSetError(conversationId, t('chat.convRef.self'))
        return
      }
      const title =
        useConversationStore.getState().conversations.find((c) => c.id === id)?.title ?? t('sidebar.newChat')
      setConversationRefs((prev) => (prev.some((ref) => ref.id === id) ? prev : [...prev, { id, title }]))
    },
    [conversationId, storeSetError, t],
  )

  useEffect(() => {
    if (!onExternalConversationCiteRef) return
    onExternalConversationCiteRef.current = citeConversationById
    return () => {
      if (onExternalConversationCiteRef.current === citeConversationById) {
        onExternalConversationCiteRef.current = null
      }
    }
  }, [citeConversationById, onExternalConversationCiteRef])

  /**
   * A conversation row dropped anywhere on the chat column becomes a pending
   * reference chip. The sidebar's rows are the only drag source for this type,
   * and the drop is a 'copy' — nothing moves; the thread is being cited.
   */
  const handleConversationDrop = useCallback(
    async (items: DropItem[]) => {
      for (const item of items) {
        if (item.kind !== 'text' || !item.types.has(CONVERSATION_DRAG_TYPE)) continue
        const id = await item.getText(CONVERSATION_DRAG_TYPE)
        citeConversationById(id)
      }
    },
    [citeConversationById],
  )

  // The half of submission that runs once the workspace has said which `@`
  // tokens are real. Split out rather than inlined because that answer is
  // asynchronous and everything below branches on it.
  const submitPrompt = useCallback(
    (text: string, references: WorkspaceReferenceRequest[], refIds: string[]) => {
      // Both kinds freeze at a turn boundary, so both are refused where there is
      // no new boundary to attach them to (interject, steer).
      const hasWorkspaceReferences = references.length > 0 || refIds.length > 0

      // Ahead of everything else, including the slash commands: while the agent
      // is working there is no turn for any of them to reshape. The field is
      // cleared only once the row exists, so a refusal is not the user paying
      // for it by retyping.
      if (queueing) {
        // The attachments go with the text, uploaded now so the queued copy is
        // the one the person saw. They used to stay behind in the composer and
        // ride along with whatever was sent next.
        const files = [...attachedFiles]
        if (!text && files.length === 0) return
        // Always a follow-up: an interjection cuts into work already going,
        // which is not a thing to do by accident, so it is chosen on the row
        // afterwards (`PromptQueue`'s steer action).
        void buildMessageContent(conversationId, text, files)
          .then((content) => queue.enqueue(content, 'follow_up', references, refIds))
          .then(() => {
            setInput('')
            setConversationRefs([])
            // Only what was queued: anything attached while the upload ran
            // belongs to the next message.
            setAttachedFiles((prev) => prev.filter((file) => !files.includes(file)))
          })
          .catch((error) => storeSetError(conversationId, String(error)))
        return
      }

      // Before the slash commands, which all ask for a turn to be started or
      // reshaped and so have nowhere to land mid-run. The field is cleared only
      // once the run has taken the text: a refusal means it was written down
      // nowhere, and retyping it would be the user paying for that.
      if (steering) {
        // A steer is text; refused rather than sent without them, which used
        // to leave them in the composer to ride along with the next message.
        // Ahead of the empty check, so a file on its own says why too.
        if (attachedFiles.length > 0) {
          storeSetError(conversationId, t('chat.attachmentFollowUpOnly'))
          return
        }
        if (!text) return
        if (hasWorkspaceReferences) {
          storeSetError(conversationId, t('chat.referenceFollowUpOnly'))
          return
        }
        void steerMessage(text).then((sent) => {
          if (sent) setInput('')
        })
        return
      }

      const files = [...attachedFiles]
      setInput('')
      setAttachedFiles([])
      setConversationRefs([])
      sendMessage(text, true, files.length > 0 ? files : undefined, undefined, undefined, references, refIds)
    },
    [sendMessage, attachedFiles, storeSetError, conversationId, steering, steerMessage, queueing, queue, t],
  )

  const handleSubmit = useCallback(() => {
    if (isArchivedChannel) return
    if (commandPendingRef.current) {
      storeSetError(conversationId, t('chat.command.busy'))
      return
    }
    if (shellSubmittingRef.current || useConversationStore.getState().sessions[conversationId]?.activeShellTurnId) {
      storeSetError(conversationId, t('chat.shell.busy'))
      return
    }
    const intent = parseComposerIntent(input)
    const text = intent.kind === 'prompt' ? intent.text.trim() : input.trim()
    const refIds = conversationRefs.map((ref) => ref.id)
    if (!text && attachedFiles.length === 0) return
    // A restored draft can point at a file or a conversation that has since
    // gone. They are shown as such; sending them would fail halfway.
    if (attachedFiles.some((file) => file.missing) || conversationRefs.some((ref) => ref.missing)) {
      storeSetError(conversationId, t('chat.draft.missingBlocksSend'))
      return
    }

    // Commands are local control input. Resolve them before queue/steer so a
    // typo cannot become a delayed model prompt and an idle-only command never
    // claims to have been queued. A pending conversation reference keeps them
    // out too — a slash command starts no turn the reference could ride.
    if (intent.kind === 'slash' && attachedFiles.length === 0 && refIds.length === 0) {
      void executeSlashCommand(intent.name, intent.args, input).catch((err) =>
        storeSetError(conversationId, String(err)),
      )
      return
    }
    if (intent.kind === 'shell' && attachedFiles.length === 0 && refIds.length === 0) {
      void executeShellCommand(intent.command, input)
      return
    }

    // Which `@` tokens are references is the workspace's answer, not the
    // parser's, so it has to be asked before anything here branches on the
    // count: whether this message may interject turns on it. Probes are
    // metadata-only and coalesced, and the field is not cleared until they are
    // back — a message held for a few milliseconds is invisible, while one
    // cleared early and then refused is retyped by the user.
    const mentions = intent.kind === 'prompt' ? intent.references : []
    if (mentions.length > 0) {
      if (referenceResolvingRef.current) return
      referenceResolvingRef.current = true
      void selectExistingReferences(mentions, probeReference)
        .then((references) => submitPrompt(text, references, refIds))
        .catch((error) => storeSetError(conversationId, String(error)))
        .finally(() => {
          referenceResolvingRef.current = false
        })
      return
    }
    submitPrompt(text, [], refIds)
  }, [
    isArchivedChannel,
    input,
    attachedFiles,
    conversationRefs,
    executeSlashCommand,
    executeShellCommand,
    storeSetError,
    conversationId,
    probeReference,
    submitPrompt,
    t,
  ])

  const body = (
    <>
      <AcpNoticeActionsContext.Provider value={acpNoticeActions}>
        <ChatTranscript
          turns={activeTurns}
          noticesByTurn={placedNotices.byTurn}
          conversationId={conversationId}
          streaming={streaming}
          onDelete={isArchivedChannel ? undefined : handleDelete}
          // Regenerate and edit are withheld on hosted sessions (history lives
          // in the adapter process) and archived channel conversations (read-only).
          onRegenerate={isHostedAgent || isArchivedChannel ? undefined : handleRegenerate}
          onContinue={isHostedAgent || isArchivedChannel ? undefined : handleContinue}
          onEdit={isHostedAgent || isArchivedChannel ? undefined : handleEdit}
          onRate={isArchivedChannel ? undefined : handleRate}
          isChannel={isArchivedChannel}
          isHosted={isHostedAgent}
          senderNames={senderNames}
          assistantAvatar={settings.selectedAssistant?.avatar}
          leading={
            <CompactedRegion
              turns={compactedTurns}
              conversationId={conversationId}
              compactedCount={compactedCount}
              compactSummary={compactSummary}
              onDelete={isArchivedChannel ? undefined : handleDelete}
              isChannel={isArchivedChannel}
              senderNames={senderNames}
              assistantAvatar={settings.selectedAssistant?.avatar}
            />
          }
          trailing={
            <TranscriptStatus
              compacting={compacting}
              error={transcriptError}
              onDismissError={() => storeSetError(conversationId, null)}
              clipboardError={session?.clipboardError ?? null}
              onDismissClipboardError={() => storeSetClipboardError(conversationId, null)}
              loadError={loadError}
              onRetryLoad={() => void storeLoadMessages(conversationId)}
              todosError={todosError}
              onRetryTodos={() => void storeLoadActiveTodos(conversationId)}
              redactionNotice={redactionNotice}
              notices={placedNotices.unplaced}
              retryText={lastQuestion}
            />
          }
          emptyState={
            // Not over a failed read: "What can I help you with?" above a
            // conversation that could not be loaded tells the reader it is
            // empty, which is the one thing nobody knows.
            messages.length === 0 && !error && !loadError ? (
              <div className="m-chat-view__empty">
                <EmptyState
                  heading={t('chat.empty.subtitle')}
                  headingLevel={3}
                  description={t('chat.startHint')}
                  actions={
                    <StarterPrompts disabled={streaming || !!shellTurnId || commandPending} onSelect={setInput} />
                  }
                />
              </div>
            ) : null
          }
          scrollToBottomLabel={t('chat.scrollToBottom')}
          throttleReveal={isMultiPane && !isFocusedPane}
        />
      </AcpNoticeActionsContext.Provider>

      {/* Pending conversation references, above the composer the way queued
          rows are: they belong to the next message, not to the one being
          typed. Pressing a chip removes it. */}
      {conversationRefs.length > 0 && (
        <div data-slot="conversation-refs-pending" className="m-chat-view__references">
          <TagGroup
            aria-label={t('chat.convRef.pending')}
            size="sm"
            onRemove={(keys) => setConversationRefs((prev) => prev.filter((ref) => !keys.has(ref.id)))}
          >
            {conversationRefs.map((ref) => {
              const name = ref.missing ? t('chat.draft.deletedConversation') : ref.title
              return (
                <Tag key={ref.id} id={ref.id} textValue={name}>
                  <span className="m-chat-view__reference-content">
                    <Messages className="m-chat-view__reference-icon" aria-hidden />
                    <span
                      data-slot="conversation-ref-title"
                      onPointerEnter={titleIfTruncated}
                      data-missing={ref.missing ? 'true' : 'false'}
                      className="m-chat-view__reference-title"
                    >
                      {name}
                    </span>
                  </span>
                </Tag>
              )
            })}
          </TagGroup>
        </div>
      )}

      {/* Above the composer, where the queue it describes is drawn. Not
            inside `PromptQueue`, which draws nothing when the list is empty —
            and an empty list is exactly what a failed first read looks like. */}
      {background.error && (
        <div data-slot="background-tasks-error" className="m-chat-view__alert">
          <ErrorAlert
            title={t(background.error.kind === 'load' ? 'chat.background.loadFailed' : 'chat.background.stopFailed')}
            message={background.error.message}
            onDismiss={background.dismissError}
          />
        </div>
      )}

      {queue.error && (
        <div data-slot="prompt-queue-error" className="m-chat-view__alert">
          <ErrorAlert
            title={t(queue.error.kind === 'load' ? 'chat.queue.loadFailed' : 'chat.queue.actionFailed')}
            message={queue.error.message}
            onRetry={queue.error.kind === 'load' ? queue.retry : undefined}
            onDismiss={queue.dismissError}
          />
        </div>
      )}

      {composerDraft.error && (
        <div data-slot="composer-draft-error" className="m-chat-view__alert">
          <ErrorAlert
            title={t(composerDraft.error.kind === 'load' ? 'chat.draft.loadFailed' : 'chat.draft.saveFailedTitle')}
            message={composerDraft.error.message}
            onRetry={composerDraft.error.kind === 'save' ? composerDraft.retry : undefined}
            onDismiss={composerDraft.dismissError}
          />
        </div>
      )}

      {isArchivedChannel ? (
        <div data-slot="archived-channel-notice" role="status" className="m-chat-view__archive-notice">
          <Info className="m-chat-view__archive-icon" aria-hidden />
          <span>{t('chat.archivedChannelNotice')}</span>
        </div>
      ) : (
        <InputBar
          conversationId={conversationId}
          isHosted={isHostedAgent}
          value={input}
          onChange={setInput}
          onSubmit={handleSubmit}
          onVoiceSend={handleVoiceSend}
          onStop={handleStop}
          disabled={streaming || !!shellTurnId || compacting || commandPending}
          awaitingApproval={awaitingApproval}
          streaming={streaming || !!shellTurnId || compacting}
          steerable={shellTurnId ? false : steerable}
          queueing={queueing}
          todos={activeTodos}
          backgroundTasks={runningTasks}
          onStopBackgroundTask={(id) => void background.stop(id)}
          queue={
            <PromptQueue
              items={queue.items}
              currentTodos={queue.items.length > 0 ? activeTodos : null}
              streaming={streaming}
              held={queue.held}
              onRemove={(id) => void queue.remove(id)}
              onReorder={(next) => void queue.reorder(next)}
              onSetDelivery={(id, delivery) => void queue.setDelivery(id, delivery)}
              onRelease={() => void queue.release()}
            />
          }
          assistants={settings.assistants}
          providers={settings.providers}
          currentAssistantId={settings.selectedAssistantId}
          currentModelId={settings.selectedModelId}
          currentProviderId={settings.selectedProviderId}
          onSelectAssistant={settings.onSelectAssistant}
          onSelectModel={settings.onSelectModel}
          thinkingLevel={settings.thinkingLevel}
          onSelectThinkingLevel={settings.onSelectThinkingLevel}
          fastMode={settings.fastMode}
          onToggleFast={settings.onToggleFast}
          mode={settings.mode}
          onSelectMode={settings.onSelectMode}
          acceptEdits={settings.acceptEdits}
          onToggleAcceptEdits={settings.onToggleAcceptEdits}
          capabilities={settings.capabilities}
          capabilitiesError={settings.capabilitiesError}
          contextInfo={contextInfo}
          branch={branch}
          compacting={compacting}
          onCompact={() => handleCompact()}
          attachedFiles={attachedFiles}
          onAttachFiles={(files) => setAttachedFiles((prev) => [...prev, ...files])}
          onRemoveFile={(idx) => setAttachedFiles((prev) => prev.filter((_, i) => i !== idx))}
          onReorderFiles={setAttachedFiles}
        />
      )}
      {confirmDialog}
    </>
  )

  return (
    // The sheet a delegation row opens lives at this level so it can outlast
    // the row — the group re-renders on every step of a live run.
    <SubAgentSheetProvider>
      {useExternalDropZone ? (
        <div ref={containerRef} className="m-chat-view">
          {body}
        </div>
      ) : (
        /* A DropZone rather than a div, so a conversation dragged off the sidebar
          can land anywhere on the chat column. It registers with the same drag
          manager React Aria's tree hooks use, keyboard drags included; drags that
          are not conversations are refused and never highlight it. */
        <DropZone
          ref={containerRef}
          aria-label={t('chat.convRef.dropLabel')}
          getDropOperation={(types) => (!isArchivedChannel && acceptsConversationDrop(types) ? 'copy' : 'cancel')}
          onDrop={(e) => {
            if (!isArchivedChannel) void handleConversationDrop(e.items)
          }}
          className="m-chat-view"
        >
          {body}
        </DropZone>
      )}
    </SubAgentSheetProvider>
  )
}

interface ChatViewProps {
  conversationId: string
  initialDraft?: InitialTurnDraft | null
  onInitialDraftConsumed?: () => void
  onCreate?: () => void | Promise<void>
  onOpenSettingsTab?: (tab: SettingsTab) => void
  isFocusedPane?: boolean
  isMultiPane?: boolean
  useExternalDropZone?: boolean
  onExternalConversationCiteRef?: RefObject<((conversationId: string) => void) | null>
}

export const ChatView = memo(function ChatView({
  conversationId,
  initialDraft,
  onInitialDraftConsumed,
  onCreate,
  onOpenSettingsTab,
  isFocusedPane,
  isMultiPane,
  useExternalDropZone,
  onExternalConversationCiteRef,
}: ChatViewProps) {
  return (
    <ChatViewInner
      conversationId={conversationId}
      initialDraft={initialDraft}
      onInitialDraftConsumed={onInitialDraftConsumed}
      onCreate={onCreate}
      onOpenSettingsTab={onOpenSettingsTab}
      isFocusedPane={isFocusedPane}
      isMultiPane={isMultiPane}
      useExternalDropZone={useExternalDropZone}
      onExternalConversationCiteRef={onExternalConversationCiteRef}
    />
  )
})
