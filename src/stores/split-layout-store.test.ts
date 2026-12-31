import { beforeEach, describe, expect, it } from 'vitest'

import { leafCount, listLeaves } from '@/lib/split-tree'
import { useConversationStore } from '@/stores/conversation-store'
import { selectVisibleConversationIds, useSplitLayoutStore } from './split-layout-store'

describe('split-layout-store', () => {
  beforeEach(() => {
    useConversationStore.setState(useConversationStore.getInitialState(), true)
    useSplitLayoutStore.getState().reset()
  })

  it('opens conversations in split panes and prevents duplicate live panes by focusing existing ones', () => {
    const split = useSplitLayoutStore.getState()
    split.openInFocusedPane('c1')
    expect(useConversationStore.getState().activeId).toBe('c1')

    split.openInSplit('c2')
    expect(leafCount(useSplitLayoutStore.getState().root)).toBe(2)
    expect(useConversationStore.getState().activeId).toBe('c2')
    expect(selectVisibleConversationIds(useSplitLayoutStore.getState())).toEqual(new Set(['c1', 'c2']))

    // Clicking an already-open conversation focuses its existing pane instead of duplicating it.
    split.openInFocusedPane('c1')
    expect(leafCount(useSplitLayoutStore.getState().root)).toBe(2)
    expect(useConversationStore.getState().activeId).toBe('c1')
    expect(listLeaves(useSplitLayoutStore.getState().root).map((l) => l.conversationId)).toEqual(['c1', 'c2'])
  })

  it('fills an existing empty slot before splitting again', () => {
    const split = useSplitLayoutStore.getState()
    split.openInFocusedPane('c1')
    split.applyPreset('2x2')
    expect(leafCount(useSplitLayoutStore.getState().root)).toBe(4)

    split.openInSplit('c2')
    expect(leafCount(useSplitLayoutStore.getState().root)).toBe(4)
    expect(listLeaves(useSplitLayoutStore.getState().root).map((l) => l.conversationId)).toEqual([
      'c1',
      'c2',
      null,
      null,
    ])
  })

  it('moves an existing conversation pane when edge-dropped onto another pane', () => {
    const split = useSplitLayoutStore.getState()
    split.openInFocusedPane('c1')
    split.openInSplit('c2')
    const panes = listLeaves(useSplitLayoutStore.getState().root)

    split.openInSplit('c2', 'top', panes[0].paneId)
    const after = useSplitLayoutStore.getState().root
    expect(leafCount(after)).toBe(2)
    expect(after.type).toBe('split')
    if (after.type === 'split') {
      expect(after.orientation).toBe('vertical')
    }
    expect(listLeaves(after).map((l) => l.conversationId)).toEqual(['c2', 'c1'])
  })

  it('closes the pane holding a removed conversation and updates activeId', () => {
    const split = useSplitLayoutStore.getState()
    split.openInFocusedPane('c1')
    split.openInSplit('c2')
    expect(useConversationStore.getState().activeId).toBe('c2')

    split.removeConversation('c2')
    expect(leafCount(useSplitLayoutStore.getState().root)).toBe(1)
    expect(useConversationStore.getState().activeId).toBe('c1')

    // Removing the last remaining conversation leaves an empty single pane.
    split.removeConversation('c1')
    expect(leafCount(useSplitLayoutStore.getState().root)).toBe(1)
    expect(useConversationStore.getState().activeId).toBeNull()
  })

  it('maximizes a single pane without losing the split tree and narrows visible ids', () => {
    const split = useSplitLayoutStore.getState()
    split.openInFocusedPane('c1')
    split.openInSplit('c2')
    const [p1] = listLeaves(useSplitLayoutStore.getState().root)

    split.toggleMaximize(p1.paneId)
    expect(useSplitLayoutStore.getState().maximizedPaneId).toBe(p1.paneId)
    expect(useConversationStore.getState().activeId).toBe('c1')
    expect(selectVisibleConversationIds(useSplitLayoutStore.getState())).toEqual(new Set(['c1']))

    split.toggleMaximize(p1.paneId)
    expect(useSplitLayoutStore.getState().maximizedPaneId).toBeNull()
    expect(selectVisibleConversationIds(useSplitLayoutStore.getState())).toEqual(new Set(['c1', 'c2']))
  })

  it('keeps focused conversation when shrinking from 4x2 down to 1x2', () => {
    const split = useSplitLayoutStore.getState()
    split.applyPreset('4x2')
    const leaves = listLeaves(useSplitLayoutStore.getState().root)
    split.openInPane(leaves[0].paneId, 'c1')
    split.openInPane(leaves[1].paneId, 'c2')
    split.openInPane(leaves[5].paneId, 'c6')
    split.focusPane(leaves[5].paneId)

    split.applyPreset('1x2')
    expect(leafCount(useSplitLayoutStore.getState().root)).toBe(2)
    expect(useConversationStore.getState().activeId).toBe('c6')
    expect(selectVisibleConversationIds(useSplitLayoutStore.getState())).toEqual(new Set(['c6', 'c1']))
  })
})
