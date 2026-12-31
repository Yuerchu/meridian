import { describe, expect, it } from 'vitest'

import {
  buildPresetTree,
  closePane,
  collectConversationIds,
  createInitialLeaf,
  equalizeTree,
  findPane,
  findPaneByConversation,
  INITIAL_PANE_ID,
  leafCount,
  listLeaves,
  MIN_PANE_HEIGHT_PX,
  MIN_PANE_WIDTH_PX,
  movePane,
  setPaneConversation,
  splitPane,
  subtreeMinSize,
  swapPanes,
  updateSplitRatio,
  type SplitBranch,
} from './split-tree'

function seqIds() {
  let p = 1
  let s = 1
  return {
    pane: () => `p-${p++}`,
    split: () => `s-${s++}`,
  }
}

describe('split-tree', () => {
  it('splits in all four directions with correct ordering and orientation', () => {
    const base = createInitialLeaf('c1')

    const right = splitPane(
      base,
      INITIAL_PANE_ID,
      'right',
      { type: 'leaf', paneId: 'p2', conversationId: 'c2' },
      's1',
    ) as SplitBranch
    expect(right.orientation).toBe('horizontal')
    expect(listLeaves(right).map((l) => l.conversationId)).toEqual(['c1', 'c2'])

    const left = splitPane(
      base,
      INITIAL_PANE_ID,
      'left',
      { type: 'leaf', paneId: 'p2', conversationId: 'c2' },
      's1',
    ) as SplitBranch
    expect(left.orientation).toBe('horizontal')
    expect(listLeaves(left).map((l) => l.conversationId)).toEqual(['c2', 'c1'])

    const bottom = splitPane(
      base,
      INITIAL_PANE_ID,
      'bottom',
      { type: 'leaf', paneId: 'p2', conversationId: 'c2' },
      's1',
    ) as SplitBranch
    expect(bottom.orientation).toBe('vertical')
    expect(listLeaves(bottom).map((l) => l.conversationId)).toEqual(['c1', 'c2'])

    const top = splitPane(
      base,
      INITIAL_PANE_ID,
      'top',
      { type: 'leaf', paneId: 'p2', conversationId: 'c2' },
      's1',
    ) as SplitBranch
    expect(top.orientation).toBe('vertical')
    expect(listLeaves(top).map((l) => l.conversationId)).toEqual(['c2', 'c1'])
  })

  it('collapses parent branch on closePane and returns surviving fallback leaf', () => {
    const ids = seqIds()
    const grid = buildPresetTree('2x2', ['c1', 'c2', 'c3', 'c4'], ids)
    expect(leafCount(grid)).toBe(4)

    const p2 = findPaneByConversation(grid, 'c2')!
    const { root: afterClose, fallbackPaneId } = closePane(grid, p2.paneId)
    expect(leafCount(afterClose)).toBe(3)
    expect(findPaneByConversation(afterClose, 'c2')).toBeNull()
    expect(fallbackPaneId).toBe(INITIAL_PANE_ID)
    expect(collectConversationIds(afterClose)).toEqual(new Set(['c1', 'c3', 'c4']))
  })

  it('swaps and moves panes across nested splits', () => {
    const ids = seqIds()
    const grid = buildPresetTree('2x2', ['c1', 'c2', 'c3', 'c4'], ids)
    const leaves = listLeaves(grid)

    const swapped = swapPanes(grid, leaves[0].paneId, leaves[3].paneId)
    expect(listLeaves(swapped).map((l) => l.conversationId)).toEqual(['c4', 'c2', 'c3', 'c1'])

    const moved = movePane(grid, leaves[3].paneId, leaves[0].paneId, 'left', 's-move')
    expect(leafCount(moved)).toBe(4)
    expect(listLeaves(moved).map((l) => l.conversationId)).toEqual(['c4', 'c1', 'c2', 'c3'])
  })

  it('equalizes unbalanced chains of same-orientation splits', () => {
    const p1 = createInitialLeaf('c1')
    const s1 = splitPane(p1, INITIAL_PANE_ID, 'right', { type: 'leaf', paneId: 'p2', conversationId: 'c2' }, 's1')
    const s2 = splitPane(s1, 'p2', 'right', { type: 'leaf', paneId: 'p3', conversationId: 'c3' }, 's2')

    const equalized = equalizeTree(s2) as SplitBranch
    expect(equalized.ratio).toBeCloseTo(33.3, 1)
    expect((equalized.second as SplitBranch).ratio).toBe(50)
  })

  it('builds balanced 2x2, 1+2, 3x2, and 4x2 presets with exact min dimensions', () => {
    const ids = seqIds()
    const grid4x2 = buildPresetTree('4x2', ['c1', 'c2', 'c3'], ids)
    expect(leafCount(grid4x2)).toBe(8)
    expect(listLeaves(grid4x2).map((l) => l.conversationId)).toEqual(['c1', 'c2', 'c3', null, null, null, null, null])
    expect(subtreeMinSize(grid4x2)).toEqual({
      width: MIN_PANE_WIDTH_PX * 4,
      height: MIN_PANE_HEIGHT_PX * 2,
    })

    const asym = buildPresetTree('1+2', ['a', 'b', 'c'], seqIds())
    expect(leafCount(asym)).toBe(3)
    expect(subtreeMinSize(asym)).toEqual({
      width: MIN_PANE_WIDTH_PX * 2,
      height: MIN_PANE_HEIGHT_PX * 2,
    })
  })

  it('updates pane conversations and clamps split ratios', () => {
    const ids = seqIds()
    const tree = buildPresetTree('1x2', ['c1', 'c2'], ids) as SplitBranch
    const updated = setPaneConversation(tree, INITIAL_PANE_ID, 'c9')
    expect(findPane(updated, INITIAL_PANE_ID)?.conversationId).toBe('c9')

    const clampedLow = updateSplitRatio(updated, tree.splitId, 1) as SplitBranch
    expect(clampedLow.ratio).toBe(5)
    const clampedHigh = updateSplitRatio(updated, tree.splitId, 99) as SplitBranch
    expect(clampedHigh.ratio).toBe(95)
  })
})
