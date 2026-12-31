import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { canSplitRect, computePaneDropZone, listLeaves } from '@/lib/split-tree'
import { useConversationStore } from '@/stores/conversation-store'
import { useSplitLayoutStore } from '@/stores/split-layout-store'

const chatViewRenders = vi.hoisted(() => new Map<string, number>())

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/components/chat/chat-view', async () => {
  const { memo } = await import('react')
  return {
    ChatView: memo(function MockChatView({ conversationId }: { conversationId: string }) {
      chatViewRenders.set(conversationId, (chatViewRenders.get(conversationId) ?? 0) + 1)
      return <div data-testid={`chat-${conversationId}`} />
    }),
  }
})
vi.mock('@/components/chat/empty-state', () => ({ EmptyState: () => <div data-testid="empty" /> }))

import { SplitWorkspace } from './split-workspace'

describe('split-workspace drop zone geometry', () => {
  it('classifies edges and center accurately', () => {
    expect(computePaneDropZone(20, 200, 600, 400)).toBe('left')
    expect(computePaneDropZone(580, 200, 600, 400)).toBe('right')
    expect(computePaneDropZone(300, 20, 600, 400)).toBe('top')
    expect(computePaneDropZone(300, 385, 600, 400)).toBe('bottom')
    expect(computePaneDropZone(300, 200, 600, 400)).toBe('center')
  })

  it('falls back to center on zero-sized boxes', () => {
    expect(computePaneDropZone(0, 0, 0, 0)).toBe('center')
  })

  it('enforces minimum pane size before allowing further splits', () => {
    expect(canSplitRect({ width: 0, height: 0 }, 'right')).toBe(true)
    expect(canSplitRect({ width: 480, height: 400 }, 'right')).toBe(true)
    expect(canSplitRect({ width: 400, height: 400 }, 'right')).toBe(false)
    expect(canSplitRect({ width: 400, height: 360 }, 'bottom')).toBe(true)
    expect(canSplitRect({ width: 400, height: 300 }, 'bottom')).toBe(false)
  })
})

describe('split-workspace render isolation', () => {
  beforeEach(() => {
    chatViewRenders.clear()
    useConversationStore.setState(useConversationStore.getInitialState(), true)
    useSplitLayoutStore.getState().reset()
  })

  it('skips ChatView re-renders during divider resize and skips unaffected panes on focus switch', () => {
    const split = useSplitLayoutStore.getState()
    split.applyPreset('3x1')
    const [p1, p2, p3] = listLeaves(useSplitLayoutStore.getState().root)
    split.openInPane(p1.paneId, 'c1')
    split.openInPane(p2.paneId, 'c2')
    split.openInPane(p3.paneId, 'c3')
    split.focusPane(p1.paneId)

    const noop = () => {}
    const noopAsync = async () => {}
    render(
      <SplitWorkspace
        conversations={[]}
        activeProjectId={null}
        pendingTurn={null}
        isMobile={false}
        onInitialDraftConsumed={noop}
        onCreateInPane={noopAsync}
        onCreateWithDraftInPane={noopAsync}
        onOpenSettingsTab={noop}
      />,
    )

    expect(chatViewRenders.get('c1')).toBe(1)
    expect(chatViewRenders.get('c2')).toBe(1)
    expect(chatViewRenders.get('c3')).toBe(1)

    // Resizing a divider must not re-render any ChatView.
    const root = useSplitLayoutStore.getState().root
    if (root.type !== 'split') throw new Error('expected split root')
    act(() => {
      useSplitLayoutStore.getState().setRatio(root.splitId, 42)
      useSplitLayoutStore.getState().setRatio(root.splitId, 58)
    })
    expect(chatViewRenders.get('c1')).toBe(1)
    expect(chatViewRenders.get('c2')).toBe(1)
    expect(chatViewRenders.get('c3')).toBe(1)

    // Moving focus from p1 to p2 must leave p3 untouched.
    act(() => {
      useSplitLayoutStore.getState().focusPane(p2.paneId)
    })
    expect(chatViewRenders.get('c3')).toBe(1)
  })
})
