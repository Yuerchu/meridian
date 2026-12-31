/**
 * Pure binary-space-partitioning (BSP) tree for split chat panes.
 *
 * Every internal node maps 1:1 to a Yuerchu UI `ResizablePanels` container
 * (`horizontal` or `vertical` with a `ratio` percentage for `first`), so
 * arbitrary grid layouts (1×2, 2×1, 2×2, 3×2, 4×2) and asymmetric Windows-Snap
 * style splits (1+2, L-shapes, nested splits) share one uniform representation.
 */

export type SplitDirection = 'left' | 'right' | 'top' | 'bottom'
export type SplitOrientation = 'horizontal' | 'vertical'
export type PaneDropZone = SplitDirection | 'center'

export interface PaneLeaf {
  type: 'leaf'
  paneId: string
  conversationId: string | null
}

export interface SplitBranch {
  type: 'split'
  splitId: string
  orientation: SplitOrientation
  /** Percentage allocated to `first` (0..100). */
  ratio: number
  first: LayoutNode
  second: LayoutNode
}

export type LayoutNode = PaneLeaf | SplitBranch

export type SplitPresetId = '1x1' | '1x2' | '2x1' | '1+2' | '2x2' | '3x1' | '3x2' | '4x2'

/** Minimum readable dimensions for a single chat pane (allows 4×2 on 1280×800+). */
export const MIN_PANE_WIDTH_PX = 240
export const MIN_PANE_HEIGHT_PX = 180

export const INITIAL_PANE_ID = 'pane-main'

export function createInitialLeaf(conversationId: string | null = null): PaneLeaf {
  return { type: 'leaf', paneId: INITIAL_PANE_ID, conversationId }
}

export function orientationForDirection(direction: SplitDirection): SplitOrientation {
  return direction === 'left' || direction === 'right' ? 'horizontal' : 'vertical'
}

/** All leaves in visual reading order (left-to-right, top-to-bottom). */
export function listLeaves(node: LayoutNode): PaneLeaf[] {
  if (node.type === 'leaf') return [node]
  return [...listLeaves(node.first), ...listLeaves(node.second)]
}

export function leafCount(node: LayoutNode): number {
  if (node.type === 'leaf') return 1
  return leafCount(node.first) + leafCount(node.second)
}

export function findPane(node: LayoutNode, paneId: string): PaneLeaf | null {
  if (node.type === 'leaf') return node.paneId === paneId ? node : null
  return findPane(node.first, paneId) ?? findPane(node.second, paneId)
}

export function findPaneByConversation(node: LayoutNode, conversationId: string): PaneLeaf | null {
  if (node.type === 'leaf') return node.conversationId === conversationId ? node : null
  return findPaneByConversation(node.first, conversationId) ?? findPaneByConversation(node.second, conversationId)
}

export function collectConversationIds(node: LayoutNode): Set<string> {
  const ids = new Set<string>()
  const walk = (current: LayoutNode) => {
    if (current.type === 'leaf') {
      if (current.conversationId !== null) ids.add(current.conversationId)
      return
    }
    walk(current.first)
    walk(current.second)
  }
  walk(node)
  return ids
}

/** Minimum pixel width and height required by a subtree so no leaf is crushed. */
export function subtreeMinSize(node: LayoutNode): { width: number; height: number } {
  if (node.type === 'leaf') {
    return { width: MIN_PANE_WIDTH_PX, height: MIN_PANE_HEIGHT_PX }
  }
  const first = subtreeMinSize(node.first)
  const second = subtreeMinSize(node.second)
  if (node.orientation === 'horizontal') {
    return {
      width: first.width + second.width,
      height: Math.max(first.height, second.height),
    }
  }
  return {
    width: Math.max(first.width, second.width),
    height: first.height + second.height,
  }
}

export function setPaneConversation(node: LayoutNode, paneId: string, conversationId: string | null): LayoutNode {
  if (node.type === 'leaf') {
    if (node.paneId !== paneId || node.conversationId === conversationId) return node
    return { ...node, conversationId }
  }
  const first = setPaneConversation(node.first, paneId, conversationId)
  const second = setPaneConversation(node.second, paneId, conversationId)
  if (first === node.first && second === node.second) return node
  return { ...node, first, second }
}

export function updateSplitRatio(node: LayoutNode, splitId: string, ratio: number): LayoutNode {
  if (node.type === 'leaf') return node
  const clamped = Math.min(95, Math.max(5, ratio))
  if (node.splitId === splitId) {
    return node.ratio === clamped ? node : { ...node, ratio: clamped }
  }
  const first = updateSplitRatio(node.first, splitId, clamped)
  const second = updateSplitRatio(node.second, splitId, clamped)
  if (first === node.first && second === node.second) return node
  return { ...node, first, second }
}

export function splitPane(
  node: LayoutNode,
  targetPaneId: string,
  direction: SplitDirection,
  newLeaf: PaneLeaf,
  splitId: string,
): LayoutNode {
  if (node.type === 'leaf') {
    if (node.paneId !== targetPaneId) return node
    const orientation = orientationForDirection(direction)
    const before = direction === 'left' || direction === 'top'
    return {
      type: 'split',
      splitId,
      orientation,
      ratio: 50,
      first: before ? newLeaf : node,
      second: before ? node : newLeaf,
    }
  }
  const first = splitPane(node.first, targetPaneId, direction, newLeaf, splitId)
  if (first !== node.first) return { ...node, first }
  const second = splitPane(node.second, targetPaneId, direction, newLeaf, splitId)
  if (second !== node.second) return { ...node, second }
  return node
}

function firstLeafId(node: LayoutNode): string {
  let current: LayoutNode = node
  while (current.type === 'split') current = current.first
  return current.paneId
}

/**
 * Remove `paneId` from the tree, collapsing its parent split to the surviving
 * sibling. Returns `fallbackPaneId` pointing at the nearest surviving leaf so
 * focus moves predictably when the focused pane closes.
 */
export function closePane(node: LayoutNode, paneId: string): { root: LayoutNode; fallbackPaneId: string | null } {
  if (node.type === 'leaf') {
    return { root: node, fallbackPaneId: node.paneId }
  }
  if (node.first.type === 'leaf' && node.first.paneId === paneId) {
    return { root: node.second, fallbackPaneId: firstLeafId(node.second) }
  }
  if (node.second.type === 'leaf' && node.second.paneId === paneId) {
    return { root: node.first, fallbackPaneId: firstLeafId(node.first) }
  }
  const left = closePane(node.first, paneId)
  if (left.root !== node.first) {
    return { root: { ...node, first: left.root }, fallbackPaneId: left.fallbackPaneId }
  }
  const right = closePane(node.second, paneId)
  if (right.root !== node.second) {
    return { root: { ...node, second: right.root }, fallbackPaneId: right.fallbackPaneId }
  }
  return { root: node, fallbackPaneId: null }
}

/**
 * Swap two leaves in place (preserving both pane identities and their
 * conversations while trading positions in the tree).
 */
export function swapPanes(node: LayoutNode, paneIdA: string, paneIdB: string): LayoutNode {
  if (paneIdA === paneIdB) return node
  const leafA = findPane(node, paneIdA)
  const leafB = findPane(node, paneIdB)
  if (!leafA || !leafB) return node

  const walk = (current: LayoutNode): LayoutNode => {
    if (current.type === 'leaf') {
      if (current.paneId === paneIdA) return leafB
      if (current.paneId === paneIdB) return leafA
      return current
    }
    const first = walk(current.first)
    const second = walk(current.second)
    if (first === current.first && second === current.second) return current
    return { ...current, first, second }
  }
  return walk(node)
}

/**
 * Detach `sourcePaneId` from its current location and re-dock it beside
 * `targetPaneId` in `direction`.
 */
export function movePane(
  node: LayoutNode,
  sourcePaneId: string,
  targetPaneId: string,
  direction: SplitDirection,
  splitId: string,
): LayoutNode {
  if (sourcePaneId === targetPaneId) return node
  const source = findPane(node, sourcePaneId)
  const target = findPane(node, targetPaneId)
  if (!source || !target) return node
  if (leafCount(node) < 2) return node

  const { root: withoutSource } = closePane(node, sourcePaneId)
  return splitPane(withoutSource, targetPaneId, direction, source, splitId)
}

function trackCount(node: LayoutNode, orientation: SplitOrientation): number {
  if (node.type === 'leaf' || node.orientation !== orientation) return 1
  return trackCount(node.first, orientation) + trackCount(node.second, orientation)
}

/**
 * Normalize split ratios so every chain of same-orientation splits receives
 * equal shares (e.g. 3 columns become 33.3% each, 4 columns become 25% each).
 */
export function equalizeTree(node: LayoutNode): LayoutNode {
  if (node.type === 'leaf') return node
  const first = equalizeTree(node.first)
  const second = equalizeTree(node.second)
  const firstTracks = trackCount(first, node.orientation)
  const secondTracks = trackCount(second, node.orientation)
  const ratio = Math.round((firstTracks / (firstTracks + secondTracks)) * 1000) / 10
  return { ...node, ratio, first, second }
}

function buildBalancedChain(items: LayoutNode[], orientation: SplitOrientation, makeSplitId: () => string): LayoutNode {
  if (items.length === 1) return items[0]
  const mid = Math.ceil(items.length / 2)
  const first = buildBalancedChain(items.slice(0, mid), orientation, makeSplitId)
  const second = buildBalancedChain(items.slice(mid), orientation, makeSplitId)
  const ratio = Math.round((mid / items.length) * 1000) / 10
  return {
    type: 'split',
    splitId: makeSplitId(),
    orientation,
    ratio,
    first,
    second,
  }
}

function buildGrid(cols: number, rows: number, leaves: PaneLeaf[], makeSplitId: () => string): LayoutNode {
  const rowNodes: LayoutNode[] = []
  for (let r = 0; r < rows; r++) {
    const rowLeaves = leaves.slice(r * cols, (r + 1) * cols)
    rowNodes.push(buildBalancedChain(rowLeaves, 'horizontal', makeSplitId))
  }
  return buildBalancedChain(rowNodes, 'vertical', makeSplitId)
}

export const SPLIT_PRESET_COUNTS: Record<SplitPresetId, number> = {
  '1x1': 1,
  '1x2': 2,
  '2x1': 2,
  '1+2': 3,
  '2x2': 4,
  '3x1': 3,
  '3x2': 6,
  '4x2': 8,
}

/**
 * Construct a balanced preset layout, reusing existing conversations in order
 * and filling any extra slots with empty leaves (`conversationId: null`).
 */
export function buildPresetTree(
  preset: SplitPresetId,
  existingConversations: (string | null)[],
  makeIds: { pane: () => string; split: () => string },
): LayoutNode {
  const needed = SPLIT_PRESET_COUNTS[preset]
  const leaves: PaneLeaf[] = Array.from({ length: needed }, (_, index) => ({
    type: 'leaf',
    paneId: index === 0 ? INITIAL_PANE_ID : makeIds.pane(),
    conversationId: existingConversations[index] ?? null,
  }))

  switch (preset) {
    case '1x1':
      return leaves[0]
    case '1x2':
      return buildGrid(2, 1, leaves, makeIds.split)
    case '2x1':
      return buildGrid(1, 2, leaves, makeIds.split)
    case '1+2':
      return {
        type: 'split',
        splitId: makeIds.split(),
        orientation: 'horizontal',
        ratio: 50,
        first: leaves[0],
        second: {
          type: 'split',
          splitId: makeIds.split(),
          orientation: 'vertical',
          ratio: 50,
          first: leaves[1],
          second: leaves[2],
        },
      }
    case '2x2':
      return buildGrid(2, 2, leaves, makeIds.split)
    case '3x1':
      return buildGrid(3, 1, leaves, makeIds.split)
    case '3x2':
      return buildGrid(3, 2, leaves, makeIds.split)
    case '4x2':
      return buildGrid(4, 2, leaves, makeIds.split)
  }
}

/**
 * Classify a pointer offset inside a pane into one of four split edges
 * (~24% strip, capped at 120px / 96px) or the center zone.
 */
export function computePaneDropZone(x: number, y: number, width: number, height: number): PaneDropZone {
  if (width <= 0 || height <= 0) return 'center'
  const edgeX = Math.min(width * 0.24, 120)
  const edgeY = Math.min(height * 0.24, 96)
  const candidates: { zone: SplitDirection; ratio: number }[] = [
    { zone: 'left', ratio: x / edgeX },
    { zone: 'right', ratio: (width - x) / edgeX },
    { zone: 'top', ratio: y / edgeY },
    { zone: 'bottom', ratio: (height - y) / edgeY },
  ]
  let best: { zone: SplitDirection; ratio: number } | null = null
  for (const candidate of candidates) {
    if (candidate.ratio < 1 && (best === null || candidate.ratio < best.ratio)) {
      best = candidate
    }
  }
  return best ? best.zone : 'center'
}

export function canSplitRect(rect: { width: number; height: number }, direction: SplitDirection): boolean {
  // jsdom reports 0×0 layout boxes; do not block splits in headless tests.
  if (rect.width === 0 && rect.height === 0) return true
  if (direction === 'left' || direction === 'right') {
    return rect.width >= MIN_PANE_WIDTH_PX * 2
  }
  return rect.height >= MIN_PANE_HEIGHT_PX * 2
}
