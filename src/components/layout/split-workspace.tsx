import './split-workspace.css'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useDrag } from 'react-aria'
import { DropZone, type DropItem } from 'react-aria-components'
import { useTranslation } from 'react-i18next'
import { GripVertical, Maximize2, Minimize2, PanelBottom, PanelRight, X } from '@keyline-icons/react/two-tone'

import { Button } from '@/components/yuerchu-ui/components/button/button'
import { ResizablePanels } from '@/components/yuerchu-ui/components/resizable-panels/resizable-panels'
import { Tooltip, TooltipTrigger } from '@/components/yuerchu-ui/components/tooltip/tooltip'
import { ChatView } from '@/components/chat/chat-view'
import { EmptyState } from '@/components/chat/empty-state'
import type { InitialTurnDraft } from '@/components/chat/conversation-draft'
import type { SettingsTab } from '@/components/settings/tabs'
import {
  canSplitRect,
  computePaneDropZone,
  findPane,
  leafCount,
  listLeaves,
  subtreeMinSize,
  type LayoutNode,
  type PaneDropZone,
  type PaneLeaf,
  type SplitDirection,
} from '@/lib/split-tree'
import { titleIfTruncated } from '@/lib/truncation'
import { useConversationStore } from '@/stores/conversation-store'
import { useSplitLayoutStore } from '@/stores/split-layout-store'
import type { ConversationInfoResponse } from '@/types'
import {
  acceptsConversationDrop,
  acceptsPaneDrop,
  acceptsSplitDrop,
  CONVERSATION_DRAG_TYPE,
  PANE_DRAG_TYPE,
} from './sidebar-dnd'

interface DropPreview {
  zone: PaneDropZone
  kind: 'conversation' | 'pane'
}

function PaneStatusDot({ conversationId }: { conversationId: string | null }) {
  const waiting = useConversationStore((s) =>
    conversationId ? Object.values(s.attention).some((a) => a.conversationId === conversationId) : false,
  )
  const streaming = useConversationStore((s) =>
    conversationId ? (s.sessions[conversationId]?.streaming ?? false) : false,
  )
  const running = useConversationStore((s) => (conversationId ? (s.backgroundRunning[conversationId] ?? 0) : 0))

  if (waiting) {
    return <span data-slot="split-pane-status" className="m-split-pane__dot" data-tone="waiting" aria-hidden />
  }
  if (streaming) {
    return <span data-slot="split-pane-status" className="m-split-pane__dot" data-tone="streaming" aria-hidden />
  }
  if (running > 0) {
    return <span data-slot="split-pane-status" className="m-split-pane__dot" data-tone="background" aria-hidden />
  }
  return null
}

const SplitPaneHeader = memo(function SplitPaneHeader({
  paneId,
  isEmpty,
  title,
  conversationId,
  isFocused,
  isMaximized,
  onSplitRight,
  onSplitBottom,
  onToggleMaximize,
  onClose,
}: {
  paneId: string
  isEmpty: boolean
  title: string
  conversationId: string | null
  isFocused: boolean
  isMaximized: boolean
  onSplitRight: () => void
  onSplitBottom: () => void
  onToggleMaximize: () => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const { dragProps, isDragging } = useDrag({
    getItems: () => [{ [PANE_DRAG_TYPE]: paneId }],
    getAllowedDropOperations: () => ['move'],
  })

  return (
    <div
      data-slot="split-pane-header"
      className="m-split-pane__header"
      data-focused={isFocused || undefined}
      data-empty={isEmpty || undefined}
    >
      <div
        {...dragProps}
        data-slot="split-pane-drag"
        className="m-split-pane__drag"
        data-dragging={isDragging || undefined}
        title={t('split.dragHint')}
      >
        <GripVertical className="m-split-pane__grip" aria-hidden />
        <PaneStatusDot conversationId={conversationId} />
        <span data-slot="split-pane-title" className="m-split-pane__title" onPointerEnter={titleIfTruncated}>
          {title}
        </span>
      </div>
      <div data-slot="split-pane-actions" className="m-split-pane__actions">
        <TooltipTrigger>
          <Button
            variant="ghost"
            size="sm"
            icon={<PanelRight />}
            aria-label={t('split.splitRight')}
            onPress={onSplitRight}
          />
          <Tooltip placement="bottom">{t('split.splitRight')}</Tooltip>
        </TooltipTrigger>
        <TooltipTrigger>
          <Button
            variant="ghost"
            size="sm"
            icon={<PanelBottom />}
            aria-label={t('split.splitDown')}
            onPress={onSplitBottom}
          />
          <Tooltip placement="bottom">{t('split.splitDown')}</Tooltip>
        </TooltipTrigger>
        <TooltipTrigger>
          <Button
            variant="ghost"
            size="sm"
            icon={isMaximized ? <Minimize2 /> : <Maximize2 />}
            aria-label={isMaximized ? t('split.restore') : t('split.maximize')}
            aria-pressed={isMaximized}
            onPress={onToggleMaximize}
          />
          <Tooltip placement="bottom">{isMaximized ? t('split.restore') : t('split.maximize')}</Tooltip>
        </TooltipTrigger>
        <TooltipTrigger>
          <Button variant="ghost" size="sm" icon={<X />} aria-label={t('split.closePane')} onPress={onClose} />
          <Tooltip placement="bottom">{t('split.closePane')}</Tooltip>
        </TooltipTrigger>
      </div>
    </div>
  )
})

export interface SplitWorkspaceProps {
  conversations: ConversationInfoResponse[]
  /** Fallback active conversation on initial synchronous render before layout store syncs. */
  activeId?: string | null
  activeProjectId: string | null
  pendingTurn: { conversationId: string; draft: InitialTurnDraft } | null
  isMobile: boolean
  onInitialDraftConsumed: () => void
  onCreateInPane: (paneId: string, projectId?: string | null) => void | Promise<void>
  onCreateWithDraftInPane: (paneId: string, draft: InitialTurnDraft) => Promise<void>
  onOpenSettingsTab: (tab: SettingsTab) => void
  onSplitBlocked?: (message: string) => void
}

const SplitPaneView = memo(function SplitPaneView({
  pane,
  totalPanes,
  isFocused,
  isMaximized,
  isMobile,
  conversations,
  activeProjectId,
  paneDraft,
  onInitialDraftConsumed,
  onCreateInPane,
  onCreateWithDraftInPane,
  onOpenSettingsTab,
  onSplitBlocked,
}: {
  pane: PaneLeaf
  totalPanes: number
  isFocused: boolean
  isMaximized: boolean
  isMobile: boolean
  conversations: ConversationInfoResponse[]
  activeProjectId: string | null
  paneDraft: InitialTurnDraft | null
  onInitialDraftConsumed: () => void
  onCreateInPane: (paneId: string, projectId?: string | null) => void | Promise<void>
  onCreateWithDraftInPane: (paneId: string, draft: InitialTurnDraft) => Promise<void>
  onOpenSettingsTab: (tab: SettingsTab) => void
  onSplitBlocked?: (message: string) => void
}) {
  const { t } = useTranslation()
  const paneRef = useRef<HTMLDivElement>(null)
  const citeRef = useRef<((conversationId: string) => void) | null>(null)
  const dragKindRef = useRef<'conversation' | 'pane' | null>(null)
  const [dropPreview, setDropPreview] = useState<DropPreview | null>(null)

  const focusPane = useSplitLayoutStore((s) => s.focusPane)
  const openInPane = useSplitLayoutStore((s) => s.openInPane)
  const openInSplit = useSplitLayoutStore((s) => s.openInSplit)
  const splitEmpty = useSplitLayoutStore((s) => s.splitEmpty)
  const closePane = useSplitLayoutStore((s) => s.closePane)
  const swapPanes = useSplitLayoutStore((s) => s.swapPanes)
  const movePane = useSplitLayoutStore((s) => s.movePane)
  const toggleMaximize = useSplitLayoutStore((s) => s.toggleMaximize)

  // Keep every visible pane's session protected from LRU eviction and updated after turns.
  useEffect(() => {
    if (!pane.conversationId) return
    const store = useConversationStore.getState()
    store.markSeen(pane.conversationId)
    return store.watchSession(pane.conversationId)
  }, [pane.conversationId])

  const conversation = useMemo(
    () => (pane.conversationId ? conversations.find((c) => c.id === pane.conversationId) : undefined),
    [conversations, pane.conversationId],
  )
  const paneTitle = pane.conversationId ? (conversation?.title ?? t('chat.newChat')) : t('split.emptyPane')

  const isArchivedChannel = useConversationStore((s) => {
    if (!pane.conversationId) return false
    const conv = s.conversations.find((c) => c.id === pane.conversationId)
    const project = conv?.project_id ? s.projects.find((p) => p.id === conv.project_id) : undefined
    return project?.source_type === 'channel_direct' || project?.source_type === 'channel_group'
  })

  const resolveZone = useCallback(
    (x: number, y: number): PaneDropZone => {
      if (isMobile) return 'center'
      const rect = paneRef.current?.getBoundingClientRect()
      if (!rect || (rect.width === 0 && rect.height === 0)) return 'center'
      return computePaneDropZone(x, y, rect.width, rect.height)
    },
    [isMobile],
  )

  const trySplitEmpty = useCallback(
    (direction: SplitDirection) => {
      const rect = paneRef.current?.getBoundingClientRect()
      if (rect && !canSplitRect(rect, direction)) {
        onSplitBlocked?.(t('split.tooNarrow'))
        return
      }
      splitEmpty(pane.paneId, direction)
    },
    [onSplitBlocked, pane.paneId, splitEmpty, t],
  )

  const handleDrop = useCallback(
    async (items: DropItem[], x: number, y: number) => {
      const rawZone = resolveZone(x, y)
      setDropPreview(null)
      const rect = paneRef.current?.getBoundingClientRect() ?? { width: 0, height: 0 }

      for (const item of items) {
        if (item.kind !== 'text') continue

        if (item.types.has(PANE_DRAG_TYPE)) {
          const sourcePaneId = await item.getText(PANE_DRAG_TYPE)
          if (!sourcePaneId || sourcePaneId === pane.paneId) continue
          if (rawZone === 'center') {
            swapPanes(sourcePaneId, pane.paneId)
          } else {
            if (!canSplitRect(rect, rawZone)) {
              onSplitBlocked?.(t('split.tooNarrow'))
              return
            }
            movePane(sourcePaneId, pane.paneId, rawZone)
          }
          return
        }

        if (item.types.has(CONVERSATION_DRAG_TYPE)) {
          const conversationId = await item.getText(CONVERSATION_DRAG_TYPE)
          if (!conversationId) continue

          // Empty pane: dropping on center (or anywhere when single empty pane) opens right here.
          if (pane.conversationId === null) {
            if (rawZone === 'center' || totalPanes === 1) {
              openInPane(pane.paneId, conversationId)
            } else {
              if (!canSplitRect(rect, rawZone)) {
                onSplitBlocked?.(t('split.tooNarrow'))
                return
              }
              openInSplit(conversationId, rawZone, pane.paneId)
            }
            return
          }

          if (rawZone === 'center') {
            if (!isArchivedChannel) {
              citeRef.current?.(conversationId)
            }
            return
          }

          if (!canSplitRect(rect, rawZone)) {
            onSplitBlocked?.(t('split.tooNarrow'))
            return
          }
          openInSplit(conversationId, rawZone, pane.paneId)
          return
        }
      }
    },
    [
      isArchivedChannel,
      movePane,
      onSplitBlocked,
      openInPane,
      openInSplit,
      pane.conversationId,
      pane.paneId,
      resolveZone,
      swapPanes,
      t,
      totalPanes,
    ],
  )

  const dropLabel = useMemo(() => {
    if (!dropPreview) return null
    if (dropPreview.kind === 'pane') {
      if (dropPreview.zone === 'center') return t('split.dropSwap')
      return t(`split.dropMove.${dropPreview.zone}`)
    }
    if (pane.conversationId === null && (dropPreview.zone === 'center' || totalPanes === 1)) {
      return t('split.dropOpenHere')
    }
    if (dropPreview.zone === 'center') {
      return isArchivedChannel ? null : t('split.dropCite')
    }
    return t(`split.dropSplit.${dropPreview.zone}`)
  }, [dropPreview, isArchivedChannel, pane.conversationId, t, totalPanes])

  const multiPane = totalPanes > 1 && !isMobile

  const handlePaneCreate = useCallback(
    (projectId?: string | null) => onCreateInPane(pane.paneId, projectId),
    [onCreateInPane, pane.paneId],
  )
  const handlePaneCreateWithDraft = useCallback(
    (draft: InitialTurnDraft) => onCreateWithDraftInPane(pane.paneId, draft),
    [onCreateWithDraftInPane, pane.paneId],
  )
  const handleSplitRight = useCallback(() => trySplitEmpty('right'), [trySplitEmpty])
  const handleSplitBottom = useCallback(() => trySplitEmpty('bottom'), [trySplitEmpty])
  const handleToggleMaximize = useCallback(() => toggleMaximize(pane.paneId), [pane.paneId, toggleMaximize])
  const handleClosePane = useCallback(() => closePane(pane.paneId), [closePane, pane.paneId])

  const paneContent = (
    <div
      ref={paneRef}
      data-slot="app-chat-pane"
      data-pane-id={pane.paneId}
      data-focused={multiPane ? (isFocused ? 'true' : 'false') : undefined}
      className={multiPane ? 'm-split-pane' : 'm-app-frame__chat-pane m-split-pane--single'}
      onPointerDownCapture={() => {
        if (multiPane && !isFocused) focusPane(pane.paneId)
      }}
      onFocusCapture={() => {
        if (multiPane && !isFocused) focusPane(pane.paneId)
      }}
    >
      {multiPane && (
        <SplitPaneHeader
          paneId={pane.paneId}
          isEmpty={pane.conversationId === null}
          conversationId={pane.conversationId}
          title={paneTitle}
          isFocused={isFocused}
          isMaximized={isMaximized}
          onSplitRight={handleSplitRight}
          onSplitBottom={handleSplitBottom}
          onToggleMaximize={handleToggleMaximize}
          onClose={handleClosePane}
        />
      )}
      <div className="m-split-pane__body">
        {pane.conversationId ? (
          <ChatView
            key={pane.conversationId}
            conversationId={pane.conversationId}
            initialDraft={paneDraft}
            onInitialDraftConsumed={onInitialDraftConsumed}
            onCreate={handlePaneCreate}
            onOpenSettingsTab={onOpenSettingsTab}
            isFocusedPane={isFocused}
            isMultiPane={multiPane}
            useExternalDropZone={!isMobile}
            onExternalConversationCiteRef={citeRef}
          />
        ) : (
          <EmptyState
            onSubmit={handlePaneCreateWithDraft}
            onCreate={handlePaneCreate}
            onOpenSettingsTab={onOpenSettingsTab}
            activeProjectId={activeProjectId}
          />
        )}
      </div>
      {dropPreview && dropLabel && (
        <div
          data-slot="split-drop-overlay"
          className="m-split-pane__drop-overlay"
          data-zone={
            dropPreview.kind === 'conversation' && pane.conversationId === null && totalPanes === 1
              ? 'center'
              : dropPreview.zone
          }
          aria-hidden
        >
          <span className="m-split-pane__drop-label">{dropLabel}</span>
        </div>
      )}
    </div>
  )

  if (isMobile) {
    return paneContent
  }

  return (
    <DropZone
      aria-label={t('split.dropRegion', { title: paneTitle })}
      className="m-split-pane__dropzone"
      getDropOperation={(types) => {
        if (acceptsPaneDrop(types)) {
          dragKindRef.current = 'pane'
          return 'move'
        }
        if (acceptsConversationDrop(types)) {
          dragKindRef.current = 'conversation'
          return 'copy'
        }
        dragKindRef.current = null
        return 'cancel'
      }}
      onDropEnter={(e) => {
        if (!dragKindRef.current) return
        setDropPreview({ zone: resolveZone(e.x, e.y), kind: dragKindRef.current })
      }}
      onDropMove={(e) => {
        if (!dragKindRef.current) return
        const nextZone = resolveZone(e.x, e.y)
        setDropPreview((current) =>
          current && current.zone === nextZone && current.kind === dragKindRef.current
            ? current
            : { zone: nextZone, kind: dragKindRef.current! },
        )
      }}
      onDropExit={() => {
        setDropPreview(null)
      }}
      onDrop={(e) => {
        if (
          !acceptsSplitDrop({ has: (type) => e.items.some((item) => item.kind === 'text' && item.types.has(type)) })
        ) {
          setDropPreview(null)
          return
        }
        void handleDrop(e.items, e.x, e.y)
      }}
    >
      {paneContent}
    </DropZone>
  )
})

function SplitTreeNode({
  node,
  totalPanes,
  focusedPaneId,
  maximizedPaneId,
  isMobile,
  conversations,
  activeProjectId,
  pendingTurn,
  onInitialDraftConsumed,
  onCreateInPane,
  onCreateWithDraftInPane,
  onOpenSettingsTab,
  onSplitBlocked,
}: {
  node: LayoutNode
  totalPanes: number
  focusedPaneId: string
  maximizedPaneId: string | null
  isMobile: boolean
  conversations: ConversationInfoResponse[]
  activeProjectId: string | null
  pendingTurn: { conversationId: string; draft: InitialTurnDraft } | null
  onInitialDraftConsumed: () => void
  onCreateInPane: (paneId: string, projectId?: string | null) => void | Promise<void>
  onCreateWithDraftInPane: (paneId: string, draft: InitialTurnDraft) => Promise<void>
  onOpenSettingsTab: (tab: SettingsTab) => void
  onSplitBlocked?: (message: string) => void
}) {
  const { t } = useTranslation()
  const setRatio = useSplitLayoutStore((s) => s.setRatio)

  if (node.type === 'leaf') {
    const paneDraft =
      node.conversationId !== null && pendingTurn?.conversationId === node.conversationId ? pendingTurn.draft : null
    return (
      <SplitPaneView
        pane={node}
        totalPanes={totalPanes}
        isFocused={node.paneId === focusedPaneId}
        isMaximized={node.paneId === maximizedPaneId}
        isMobile={isMobile}
        conversations={conversations}
        activeProjectId={activeProjectId}
        paneDraft={paneDraft}
        onInitialDraftConsumed={onInitialDraftConsumed}
        onCreateInPane={onCreateInPane}
        onCreateWithDraftInPane={onCreateWithDraftInPane}
        onOpenSettingsTab={onOpenSettingsTab}
        onSplitBlocked={onSplitBlocked}
      />
    )
  }

  const firstMin = subtreeMinSize(node.first)
  const secondMin = subtreeMinSize(node.second)
  const minSize =
    node.orientation === 'horizontal' ? (`${firstMin.width}px` as const) : (`${firstMin.height}px` as const)
  const maxSize =
    node.orientation === 'horizontal' ? (`${-secondMin.width}px` as const) : (`${-secondMin.height}px` as const)

  return (
    <ResizablePanels
      orientation={node.orientation}
      size={node.ratio}
      defaultSize={50}
      minSize={minSize}
      maxSize={maxSize}
      onSizeChange={(next) => setRatio(node.splitId, next)}
      aria-label={t('split.resizeHandle')}
      className="m-split-branch"
    >
      {[
        <SplitTreeNode
          key={node.first.type === 'leaf' ? node.first.paneId : node.first.splitId}
          node={node.first}
          totalPanes={totalPanes}
          focusedPaneId={focusedPaneId}
          maximizedPaneId={maximizedPaneId}
          isMobile={isMobile}
          conversations={conversations}
          activeProjectId={activeProjectId}
          pendingTurn={pendingTurn}
          onInitialDraftConsumed={onInitialDraftConsumed}
          onCreateInPane={onCreateInPane}
          onCreateWithDraftInPane={onCreateWithDraftInPane}
          onOpenSettingsTab={onOpenSettingsTab}
          onSplitBlocked={onSplitBlocked}
        />,
        <SplitTreeNode
          key={node.second.type === 'leaf' ? node.second.paneId : node.second.splitId}
          node={node.second}
          totalPanes={totalPanes}
          focusedPaneId={focusedPaneId}
          maximizedPaneId={maximizedPaneId}
          isMobile={isMobile}
          conversations={conversations}
          activeProjectId={activeProjectId}
          pendingTurn={pendingTurn}
          onInitialDraftConsumed={onInitialDraftConsumed}
          onCreateInPane={onCreateInPane}
          onCreateWithDraftInPane={onCreateWithDraftInPane}
          onOpenSettingsTab={onOpenSettingsTab}
          onSplitBlocked={onSplitBlocked}
        />,
      ]}
    </ResizablePanels>
  )
}

export function SplitWorkspace(props: SplitWorkspaceProps) {
  const root = useSplitLayoutStore((s) => s.root)
  const focusedPaneId = useSplitLayoutStore((s) => s.focusedPaneId)
  const maximizedPaneId = useSplitLayoutStore((s) => s.maximizedPaneId)
  const totalPanes = leafCount(root)

  // Mobile narrow viewports or a maximized pane show only that single leaf while
  // keeping the underlying split tree intact for restoration.
  const effectiveNode: LayoutNode = useMemo(() => {
    if (
      root.type === 'leaf' &&
      root.conversationId === null &&
      props.activeId !== undefined &&
      props.activeId !== null
    ) {
      return { ...root, conversationId: props.activeId }
    }
    if (props.isMobile) {
      return findPane(root, focusedPaneId) ?? listLeaves(root)[0]
    }
    if (maximizedPaneId !== null) {
      return findPane(root, maximizedPaneId) ?? root
    }
    return root
  }, [focusedPaneId, maximizedPaneId, props.activeId, props.isMobile, root])

  return (
    <div
      data-slot="split-workspace"
      className="m-split-workspace"
      data-multi={totalPanes > 1 && !props.isMobile ? 'true' : undefined}
    >
      <SplitTreeNode
        node={effectiveNode}
        totalPanes={totalPanes}
        focusedPaneId={focusedPaneId}
        maximizedPaneId={maximizedPaneId}
        isMobile={props.isMobile}
        conversations={props.conversations}
        activeProjectId={props.activeProjectId}
        pendingTurn={props.pendingTurn}
        onInitialDraftConsumed={props.onInitialDraftConsumed}
        onCreateInPane={props.onCreateInPane}
        onCreateWithDraftInPane={props.onCreateWithDraftInPane}
        onOpenSettingsTab={props.onOpenSettingsTab}
        onSplitBlocked={props.onSplitBlocked}
      />
    </div>
  )
}
