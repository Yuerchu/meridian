import { create } from 'zustand'

import { api } from '@/api'
import { useConversationStore } from '@/stores/conversation-store'
import type {
  BoardAgentKind,
  BoardLockInfoResponse,
  BoardStage,
  BoardTaskInfoResponse,
  BoardTaskReviewInfoResponse,
} from '@/types'

/**
 * The agent board: its cards as the backend has them, and what the page is
 * showing of them.
 *
 * The cards are read whole on open and again on every `board-updated` — a
 * move renumbers a column, so patching one card would leave its neighbours'
 * positions stale. What each agent is doing is not here: it is the
 * conversation store's (sessions, the attention queue), and the board reads
 * it from there so a card and the transcript can never disagree. Loading the
 * cards also loads a snapshot for every card's conversation that has no
 * session yet, which is what gives an unopened conversation its turns.
 */
interface BoardState {
  tasks: BoardTaskInfoResponse[]
  reviews: BoardTaskReviewInfoResponse[]
  locks: BoardLockInfoResponse[]
  loaded: boolean
  /** True once card/review/lock metadata has been fetched (without preloading messages). */
  indexLoaded: boolean
  error: string | null
  load: () => Promise<void>
  /** Fetch card/review/lock metadata only, without preloading conversation messages. */
  loadIndex: () => Promise<void>

  /** Columns drawn full width; the rest are folded to a rail. */
  openColumns: BoardStage[]
  setColumnOpen: (stage: BoardStage, open: boolean) => void
  setOpenColumns: (stages: BoardStage[]) => void
  /** Cards opened in place; several at once. */
  expanded: string[]
  setExpanded: (id: string, open: boolean) => void
  /** The card the strip or PageUp / PageDown last went to. */
  focused: string | null
  setFocused: (id: string | null) => void
  /** Which agent a card starts with, the last one chosen. */
  agentKind: BoardAgentKind
  setAgentKind: (kind: BoardAgentKind) => void
  /** Which configured ACP agent profile a board card uses when `agentKind === 'acp'`. */
  acpAgentId: string | null
  setAcpAgentId: (id: string | null) => void
  /**
   * What is typed in a card's box. Held here because masonry deals cards into
   * a new `CardList` when the lane count changes, and React treats that as a
   * remount — local state in the composer would throw the text away.
   */
  composerText: Record<string, string>
  setComposerText: (id: string, value: string) => void
  /**
   * The project a draft will create under. Same remount as the text: a draft
   * that kept its words and forgot its project would start in a different
   * repository.
   */
  draftProjectId: Record<string, string>
  setDraftProjectId: (id: string, projectId: string | null) => void
}

const AGENT_KIND_KEY = 'meridian.board.agentKind'
const ACP_AGENT_ID_KEY = 'meridian.board.acpAgentId'

function storedAgentKind(): BoardAgentKind {
  const stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(AGENT_KIND_KEY)
  // An unknown or absent value is a first visit, not a corrupt one: the
  // choice is the person's convenience, and the native agent is the app's own.
  return stored === 'acp' || stored === 'claude_code' ? 'acp' : 'native'
}

function storedAcpAgentId(): string | null {
  return typeof localStorage === 'undefined' ? null : localStorage.getItem(ACP_AGENT_ID_KEY)
}

function preloadStageTasks(tasks: readonly BoardTaskInfoResponse[], stages: readonly BoardStage[]) {
  const openSet = new Set(stages)
  const conversations = useConversationStore.getState()
  for (const task of tasks) {
    if (task.conversation_id === null || !openSet.has(task.stage)) continue
    const existing = conversations.sessions[task.conversation_id]
    if (!existing || (existing.messages.length === 0 && existing.turns.length === 0 && !existing.streaming)) {
      void conversations.loadMessages(task.conversation_id)
    }
  }
}

export const useBoardStore = create<BoardState>((set, get) => ({
  tasks: [],
  reviews: [],
  locks: [],
  loaded: false,
  indexLoaded: false,
  error: null,
  loadIndex: async () => {
    let tasks: BoardTaskInfoResponse[]
    let reviews: BoardTaskReviewInfoResponse[]
    let locks: BoardLockInfoResponse[]
    try {
      ;[tasks, reviews, locks] = await Promise.all([
        api.board.listTasks(),
        api.board.listTaskReviews(),
        api.board.listLocks({ project_id: null }),
      ])
    } catch (err) {
      set({ error: String(err) })
      return
    }
    set({ tasks, reviews, locks, indexLoaded: true, error: null })
  },
  load: async () => {
    let tasks: BoardTaskInfoResponse[]
    let reviews: BoardTaskReviewInfoResponse[]
    let locks: BoardLockInfoResponse[]
    try {
      ;[tasks, reviews, locks] = await Promise.all([
        api.board.listTasks(),
        api.board.listTaskReviews(),
        api.board.listLocks({ project_id: null }),
      ])
    } catch (err) {
      set({ error: String(err) })
      return
    }
    set({ tasks, reviews, locks, loaded: true, indexLoaded: true, error: null })
    preloadStageTasks(tasks, get().openColumns)
    const conversations = useConversationStore.getState()
    for (const rev of reviews) {
      if ((rev.status === 'running' || rev.status === 'blocked') && !conversations.sessions[rev.conversation_id]) {
        void conversations.loadMessages(rev.conversation_id)
      }
    }
  },

  openColumns: ['running'],
  setColumnOpen: (stage, open) => {
    set(({ openColumns }) => ({
      openColumns: open ? [...new Set([...openColumns, stage])] : openColumns.filter((s) => s !== stage),
    }))
    if (open) preloadStageTasks(get().tasks, [stage])
  },
  setOpenColumns: (openColumns) => {
    set({ openColumns })
    preloadStageTasks(get().tasks, openColumns)
  },
  expanded: [],
  setExpanded: (id, open) =>
    set(({ expanded }) => ({
      expanded: open ? [...new Set([...expanded, id])] : expanded.filter((e) => e !== id),
    })),
  focused: null,
  setFocused: (focused) => set({ focused }),
  agentKind: storedAgentKind(),
  setAgentKind: (agentKind) => {
    if (typeof localStorage !== 'undefined') localStorage.setItem(AGENT_KIND_KEY, agentKind)
    set({ agentKind })
  },
  acpAgentId: storedAcpAgentId(),
  setAcpAgentId: (acpAgentId) => {
    if (typeof localStorage !== 'undefined') {
      if (acpAgentId) localStorage.setItem(ACP_AGENT_ID_KEY, acpAgentId)
      else localStorage.removeItem(ACP_AGENT_ID_KEY)
    }
    set({ acpAgentId })
  },
  composerText: {},
  setComposerText: (id, value) =>
    set(({ composerText }) => {
      if (value === '') {
        const { [id]: _dropped, ...rest } = composerText
        return { composerText: rest }
      }
      return { composerText: { ...composerText, [id]: value } }
    }),
  draftProjectId: {},
  setDraftProjectId: (id, projectId) =>
    set(({ draftProjectId }) => {
      if (projectId === null) {
        const { [id]: _dropped, ...rest } = draftProjectId
        return { draftProjectId: rest }
      }
      return { draftProjectId: { ...draftProjectId, [id]: projectId } }
    }),
}))
