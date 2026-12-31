import { create } from 'zustand'

import {
  buildPresetTree,
  closePane as closePaneInTree,
  collectConversationIds,
  createInitialLeaf,
  equalizeTree,
  findPane,
  findPaneByConversation,
  INITIAL_PANE_ID,
  leafCount,
  listLeaves,
  movePane as movePaneInTree,
  setPaneConversation,
  SPLIT_PRESET_COUNTS,
  splitPane as splitPaneInTree,
  swapPanes as swapPanesInTree,
  updateSplitRatio,
  type LayoutNode,
  type SplitDirection,
  type SplitPresetId,
} from '@/lib/split-tree'
import { useConversationStore } from '@/stores/conversation-store'

let nextPaneSeq = 1
let nextSplitSeq = 1

function makePaneId(): string {
  return `pane-${nextPaneSeq++}`
}

function makeSplitId(): string {
  return `split-${nextSplitSeq++}`
}

function syncActiveConversation(conversationId: string | null): void {
  const store = useConversationStore.getState()
  if (store.activeId !== conversationId) {
    store.setActiveId(conversationId)
  } else if (conversationId !== null) {
    store.markSeen(conversationId)
  }
}

export interface SplitLayoutStore {
  root: LayoutNode
  focusedPaneId: string
  /** When set, this pane temporarily fills the chat viewport while preserving the split tree. */
  maximizedPaneId: string | null

  focusPane: (paneId: string) => void
  /** Load `conversationId` into the focused pane, or focus its existing pane if already open. */
  openInFocusedPane: (conversationId: string | null) => void
  /** Load `conversationId` into a specific pane (e.g. a brand-new conversation started in an empty pane). */
  openInPane: (paneId: string, conversationId: string | null) => void
  /**
   * Open `conversationId` in a split pane.
   * - If `targetPaneId` + `direction` are specified (edge drop): splits that pane
   *   (or moves `conversationId`'s existing pane there if already open).
   * - Otherwise (sidebar menu / Alt+click / middle-click): focuses the existing pane
   *   if already open, fills the first empty pane if one exists, or splits the focused
   *   pane to the right.
   */
  openInSplit: (conversationId: string, direction?: SplitDirection, targetPaneId?: string) => void
  /** Split `targetPaneId` in `direction` with an empty slot ready for picking or starting a thread. */
  splitEmpty: (targetPaneId: string, direction: SplitDirection) => void
  closePane: (paneId: string) => void
  closeOtherPanes: (keepPaneId?: string) => void
  swapPanes: (sourcePaneId: string, targetPaneId: string) => void
  movePane: (sourcePaneId: string, targetPaneId: string, direction: SplitDirection) => void
  setRatio: (splitId: string, ratio: number) => void
  equalize: () => void
  toggleMaximize: (paneId: string) => void
  applyPreset: (preset: SplitPresetId) => void
  /** Clean up a deleted or archived conversation from whichever pane held it. */
  removeConversation: (conversationId: string) => void
  /**
   * Reconcile external writes to `conversationStore.activeId` (e.g. back-stack
   * navigation, project selection clearing activeId, tests) into the focused pane.
   */
  syncFromActiveId: (activeId: string | null) => void
  reset: () => void
}

function initialState() {
  return {
    root: createInitialLeaf(null) as LayoutNode,
    focusedPaneId: INITIAL_PANE_ID,
    maximizedPaneId: null as string | null,
  }
}

export const useSplitLayoutStore = create<SplitLayoutStore>((set, get) => ({
  ...initialState(),

  focusPane: (paneId) => {
    const { root, focusedPaneId, maximizedPaneId } = get()
    const target = findPane(root, paneId)
    if (!target) return
    if (focusedPaneId !== paneId || (maximizedPaneId !== null && maximizedPaneId !== paneId)) {
      set({
        focusedPaneId: paneId,
        maximizedPaneId: maximizedPaneId !== null && maximizedPaneId !== paneId ? null : maximizedPaneId,
      })
    }
    syncActiveConversation(target.conversationId)
  },

  openInFocusedPane: (conversationId) => {
    const { root, focusedPaneId, maximizedPaneId } = get()
    if (conversationId !== null) {
      const existing = findPaneByConversation(root, conversationId)
      if (existing) {
        set({
          focusedPaneId: existing.paneId,
          maximizedPaneId: maximizedPaneId !== null && maximizedPaneId !== existing.paneId ? null : maximizedPaneId,
        })
        syncActiveConversation(conversationId)
        return
      }
    }
    const focused = findPane(root, focusedPaneId) ?? listLeaves(root)[0]
    const nextRoot = setPaneConversation(root, focused.paneId, conversationId)
    set({ root: nextRoot, focusedPaneId: focused.paneId })
    syncActiveConversation(conversationId)
  },

  openInPane: (paneId, conversationId) => {
    const { root, maximizedPaneId } = get()
    const target = findPane(root, paneId)
    if (!target) {
      get().openInFocusedPane(conversationId)
      return
    }
    if (conversationId !== null) {
      const existing = findPaneByConversation(root, conversationId)
      if (existing && existing.paneId !== paneId) {
        // Already open elsewhere: focus that pane rather than mounting duplicate live transcripts.
        set({
          focusedPaneId: existing.paneId,
          maximizedPaneId: maximizedPaneId !== null && maximizedPaneId !== existing.paneId ? null : maximizedPaneId,
        })
        syncActiveConversation(conversationId)
        return
      }
    }
    const nextRoot = setPaneConversation(root, paneId, conversationId)
    set({
      root: nextRoot,
      focusedPaneId: paneId,
      maximizedPaneId: maximizedPaneId !== null && maximizedPaneId !== paneId ? null : maximizedPaneId,
    })
    syncActiveConversation(conversationId)
  },

  openInSplit: (conversationId, direction, targetPaneId) => {
    const { root, focusedPaneId } = get()
    const existing = findPaneByConversation(root, conversationId)

    // Explicit edge drop onto a specific pane: move existing pane or split target.
    if (targetPaneId && direction) {
      const target = findPane(root, targetPaneId)
      if (!target) return
      if (existing) {
        if (existing.paneId === targetPaneId) {
          set({ focusedPaneId: existing.paneId, maximizedPaneId: null })
          syncActiveConversation(conversationId)
          return
        }
        const nextRoot = movePaneInTree(root, existing.paneId, targetPaneId, direction, makeSplitId())
        set({ root: nextRoot, focusedPaneId: existing.paneId, maximizedPaneId: null })
        syncActiveConversation(conversationId)
        return
      }
      const newPaneId = makePaneId()
      const nextRoot = splitPaneInTree(
        root,
        targetPaneId,
        direction,
        { type: 'leaf', paneId: newPaneId, conversationId },
        makeSplitId(),
      )
      set({ root: nextRoot, focusedPaneId: newPaneId, maximizedPaneId: null })
      syncActiveConversation(conversationId)
      return
    }

    // Quick split (sidebar menu / Alt+click / middle-click):
    if (existing) {
      set({ focusedPaneId: existing.paneId, maximizedPaneId: null })
      syncActiveConversation(conversationId)
      return
    }

    const leaves = listLeaves(root)
    // If single empty pane, simply fill it rather than splitting an empty pane.
    if (leaves.length === 1 && leaves[0].conversationId === null) {
      const nextRoot = setPaneConversation(root, leaves[0].paneId, conversationId)
      set({ root: nextRoot, focusedPaneId: leaves[0].paneId, maximizedPaneId: null })
      syncActiveConversation(conversationId)
      return
    }

    // Prefer filling an existing empty slot before creating another split.
    const emptySlot = leaves.find((leaf) => leaf.conversationId === null)
    if (emptySlot) {
      const nextRoot = setPaneConversation(root, emptySlot.paneId, conversationId)
      set({ root: nextRoot, focusedPaneId: emptySlot.paneId, maximizedPaneId: null })
      syncActiveConversation(conversationId)
      return
    }

    const anchorId = findPane(root, focusedPaneId)?.paneId ?? leaves[0].paneId
    const newPaneId = makePaneId()
    const nextRoot = splitPaneInTree(
      root,
      anchorId,
      direction ?? 'right',
      { type: 'leaf', paneId: newPaneId, conversationId },
      makeSplitId(),
    )
    set({ root: nextRoot, focusedPaneId: newPaneId, maximizedPaneId: null })
    syncActiveConversation(conversationId)
  },

  splitEmpty: (targetPaneId, direction) => {
    const { root } = get()
    if (!findPane(root, targetPaneId)) return
    const newPaneId = makePaneId()
    const nextRoot = splitPaneInTree(
      root,
      targetPaneId,
      direction,
      { type: 'leaf', paneId: newPaneId, conversationId: null },
      makeSplitId(),
    )
    set({ root: nextRoot, focusedPaneId: newPaneId, maximizedPaneId: null })
    syncActiveConversation(null)
  },

  closePane: (paneId) => {
    const { root, focusedPaneId, maximizedPaneId } = get()
    if (leafCount(root) <= 1) {
      if (root.type === 'leaf' && root.paneId === paneId && root.conversationId !== null) {
        set({ root: { ...root, conversationId: null }, maximizedPaneId: null })
        syncActiveConversation(null)
      }
      return
    }
    const { root: nextRoot, fallbackPaneId } = closePaneInTree(root, paneId)
    if (nextRoot === root) return
    const nextFocusedId = focusedPaneId === paneId ? (fallbackPaneId ?? listLeaves(nextRoot)[0].paneId) : focusedPaneId
    const nextMaximized = maximizedPaneId === paneId || leafCount(nextRoot) <= 1 ? null : maximizedPaneId
    set({
      root: nextRoot,
      focusedPaneId: nextFocusedId,
      maximizedPaneId: nextMaximized,
    })
    const nextFocused = findPane(nextRoot, nextFocusedId)
    syncActiveConversation(nextFocused?.conversationId ?? null)
  },

  closeOtherPanes: (keepPaneId) => {
    const { root, focusedPaneId } = get()
    const keeper = findPane(root, keepPaneId ?? focusedPaneId) ?? listLeaves(root)[0]
    const nextRoot: LayoutNode = {
      type: 'leaf',
      paneId: keeper.paneId,
      conversationId: keeper.conversationId,
    }
    set({ root: nextRoot, focusedPaneId: keeper.paneId, maximizedPaneId: null })
    syncActiveConversation(keeper.conversationId)
  },

  swapPanes: (sourcePaneId, targetPaneId) => {
    const { root } = get()
    const nextRoot = swapPanesInTree(root, sourcePaneId, targetPaneId)
    if (nextRoot === root) return
    const moved = findPane(nextRoot, sourcePaneId)
    set({ root: nextRoot, focusedPaneId: sourcePaneId, maximizedPaneId: null })
    if (moved) syncActiveConversation(moved.conversationId)
  },

  movePane: (sourcePaneId, targetPaneId, direction) => {
    const { root } = get()
    const nextRoot = movePaneInTree(root, sourcePaneId, targetPaneId, direction, makeSplitId())
    if (nextRoot === root) return
    const moved = findPane(nextRoot, sourcePaneId)
    set({ root: nextRoot, focusedPaneId: sourcePaneId, maximizedPaneId: null })
    if (moved) syncActiveConversation(moved.conversationId)
  },

  setRatio: (splitId, ratio) => {
    set((state) => {
      const nextRoot = updateSplitRatio(state.root, splitId, ratio)
      return nextRoot === state.root ? state : { root: nextRoot }
    })
  },

  equalize: () => {
    set((state) => ({ root: equalizeTree(state.root) }))
  },

  toggleMaximize: (paneId) => {
    const { root, maximizedPaneId } = get()
    if (leafCount(root) <= 1) {
      if (maximizedPaneId !== null) set({ maximizedPaneId: null })
      return
    }
    const target = findPane(root, paneId)
    if (!target) return
    const nextMaximized = maximizedPaneId === paneId ? null : paneId
    set({ maximizedPaneId: nextMaximized, focusedPaneId: paneId })
    syncActiveConversation(target.conversationId)
  },

  applyPreset: (preset) => {
    const { root, focusedPaneId } = get()
    const leaves = listLeaves(root)
    const focused = findPane(root, focusedPaneId) ?? leaves[0]
    const targetCount = SPLIT_PRESET_COUNTS[preset]

    // Preserve currently open conversations in reading order; if shrinking below
    // current count, ensure the focused conversation is never dropped.
    const open = leaves.map((l) => l.conversationId).filter((id): id is string => id !== null)
    let ordered: (string | null)[] = open
    if (focused.conversationId !== null && open.length > targetCount) {
      const withoutFocused = open.filter((id) => id !== focused.conversationId)
      ordered = [focused.conversationId, ...withoutFocused]
    }
    const nextRoot = buildPresetTree(preset, ordered, { pane: makePaneId, split: makeSplitId })
    const nextLeaves = listLeaves(nextRoot)
    const focusedMatch =
      focused.conversationId !== null ? nextLeaves.find((l) => l.conversationId === focused.conversationId) : null
    const nextFocused = focusedMatch ?? nextLeaves[0]
    set({
      root: nextRoot,
      focusedPaneId: nextFocused.paneId,
      maximizedPaneId: null,
    })
    syncActiveConversation(nextFocused.conversationId)
  },

  removeConversation: (conversationId) => {
    const { root, focusedPaneId, maximizedPaneId } = get()
    const holder = findPaneByConversation(root, conversationId)
    if (!holder) return
    if (leafCount(root) <= 1) {
      set({
        root: setPaneConversation(root, holder.paneId, null),
        maximizedPaneId: null,
      })
      if (useConversationStore.getState().activeId === conversationId) {
        syncActiveConversation(null)
      }
      return
    }
    const { root: nextRoot, fallbackPaneId } = closePaneInTree(root, holder.paneId)
    const nextFocusedId =
      focusedPaneId === holder.paneId ? (fallbackPaneId ?? listLeaves(nextRoot)[0].paneId) : focusedPaneId
    const nextMaximized = maximizedPaneId === holder.paneId || leafCount(nextRoot) <= 1 ? null : maximizedPaneId
    set({
      root: nextRoot,
      focusedPaneId: nextFocusedId,
      maximizedPaneId: nextMaximized,
    })
    const nextFocused = findPane(nextRoot, nextFocusedId)
    syncActiveConversation(nextFocused?.conversationId ?? null)
  },

  syncFromActiveId: (activeId) => {
    const { root, focusedPaneId, maximizedPaneId } = get()
    const focused = findPane(root, focusedPaneId) ?? listLeaves(root)[0]
    if (focused.conversationId === activeId) return
    if (activeId !== null) {
      const existing = findPaneByConversation(root, activeId)
      if (existing) {
        set({
          focusedPaneId: existing.paneId,
          maximizedPaneId: maximizedPaneId !== null && maximizedPaneId !== existing.paneId ? null : maximizedPaneId,
        })
        return
      }
    }
    set({
      root: setPaneConversation(root, focused.paneId, activeId),
      focusedPaneId: focused.paneId,
    })
  },

  reset: () => {
    set(initialState())
  },
}))

/**
 * Conversation ids currently visible in the chat workspace.
 * When `singlePaneOnly` is true (mobile narrow viewport) or a pane is maximized,
 * only the single shown pane counts as visible on screen.
 */
export function selectVisibleConversationIds(
  state: Pick<SplitLayoutStore, 'root' | 'focusedPaneId' | 'maximizedPaneId'>,
  singlePaneOnly = false,
): Set<string> {
  if (singlePaneOnly || state.maximizedPaneId !== null) {
    const shownId = state.maximizedPaneId ?? state.focusedPaneId
    const leaf = findPane(state.root, shownId) ?? listLeaves(state.root)[0]
    return leaf?.conversationId ? new Set([leaf.conversationId]) : new Set()
  }
  return collectConversationIds(state.root)
}
