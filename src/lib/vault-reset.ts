import { useBoardStore } from '@/stores/board-store'
import { useConversationStore } from '@/stores/conversation-store'
import { usePlanReviewStore } from '@/stores/plan-review-store'
import { useSplitLayoutStore } from '@/stores/split-layout-store'
import { useUndoStore } from '@/stores/undo-store'

/**
 * Wipe sensitive conversation, board, plan-review, split-layout, and pending-undo
 * state from in-memory Zustand stores when the vault locks or enters Safe Mode recovery.
 */
export function wipeSensitiveStores(): void {
  useConversationStore.setState(useConversationStore.getInitialState(), true)
  useSplitLayoutStore.getState().reset()
  usePlanReviewStore.setState({
    activeReviewId: null,
    summaries: {},
  })
  useBoardStore.setState({
    tasks: [],
    reviews: [],
    locks: [],
    loaded: false,
    indexLoaded: false,
    error: null,
    expanded: [],
    focused: null,
    composerText: {},
    draftProjectId: {},
  })
  useUndoStore.setState({
    pending: null,
    hidden: new Set(),
  })
}
