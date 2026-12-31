import './app-shell.css'
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Kbd } from '@/components/yuerchu-ui/components/kbd/kbd'
import { Alert } from '@/components/yuerchu-ui/components/alert/alert'
import { Tooltip, TooltipTrigger } from '@/components/yuerchu-ui/components/tooltip/tooltip'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { ToastRegion } from '@/components/yuerchu-ui/components/toast/toast'
import { PathBar } from '@/components/yuerchu-ui/components/path-bar/path-bar'
import { ResizablePanels } from '@/components/yuerchu-ui/components/resizable-panels/resizable-panels'
import { AppShell as LibraryAppShell } from '@/components/yuerchu-ui/templates/app-shell/app-shell'
import { ArrowLeft, FolderTree, LayoutDashboard, Menu, Search } from '@keyline-icons/react/two-tone'
import { api } from '@/api'
import { isRemote } from '@/lib/transport'
import { useBoardStore } from '@/stores/board-store'
import { useConversationStore } from '@/stores/conversation-store'
import { useSplitLayoutStore } from '@/stores/split-layout-store'
import { ChangesPanel } from '@/components/chat/changes-panel'
import { clearSettingsTabDirty, useSettingsTabDirty } from '@/components/settings/dirty-guard'
import { useConfirm } from '@/hooks/use-confirm'
import { useBackGesture, useHistoryLevel } from '@/hooks/use-history-level'
import { useHotkey } from '@/hooks/use-hotkey'
import { useIsMobile } from '@/hooks/use-mobile'
import { usePlatform } from '@/hooks/use-platform'
import { usePlanReviewStore } from '@/stores/plan-review-store'
import { usePlanReviewNavigation } from '@/components/plan-review/navigation'
import { ApprovalNotifications } from './approval-notifications'
import { AppSidebar, type SessionPickerRequest } from './app-sidebar'
import { AttachBoardDialog } from './attach-board-dialog'
import { CHANGES_SPLIT } from './changes-split'
import { ClaudeSessionPicker } from './claude-session-picker'
import { CommandPalette } from './command-palette'
import { NewHostedSessionPage, type NewHostedSessionRequest } from './new-hosted-session-page'
import { RemoteSessionPicker } from './remote-session-picker'
import {
  HeaderTrailProvider,
  sameHeaderTrailSegments,
  type HeaderTrail,
  type HeaderTrailRegistration,
} from './header-trail'
import { NotificationInbox } from './notification-inbox'
import { RemoteStatus } from './remote-status'
import { SplitLayoutMenu } from './split-layout-menu'
import { SplitWorkspace } from './split-workspace'
import type { ShellProps } from './shell-props'
import { titleIfTruncated } from '@/lib/truncation'

const SettingsPage = lazy(() => import('@/components/settings'))
const BoardPage = lazy(() => import('@/components/board/board-page').then((module) => ({ default: module.BoardPage })))
const StudioPage = lazy(() => import('@/components/studio').then((module) => ({ default: module.StudioPage })))
const PlanReviewPage = lazy(() =>
  import('@/components/plan-review/plan-review-page').then((module) => ({ default: module.PlanReviewPage })),
)

/**
 * The whole application frame, on every platform.
 *
 * There were two of these. The phone had a stack of screens — a conversation
 * list, a settings index, a settings section — pushed over an always-mounted
 * chat, and the desktop had this. Two shells meant two answers to every
 * question, and the seam between them was a width read once at startup: a
 * Windows window dragged narrow kept the panel it could no longer show, and a
 * tablet in landscape got the desktop shell it had not been designed for.
 *
 * One frame instead. The sidebar is the conversation list, as a panel above
 * 768px and as a sheet below it — Sidebar renders both from the same tree — and
 * settings is a page beside the chat rather than a screen on top of it. What
 * the phone loses is nothing it had: the back gesture still closes the sheet,
 * because that is a level (`useHistoryLevel`), which is all the stack was
 * really being used for by the end.
 *
 * Nothing here branches on width. The one platform question left is who owns
 * the back gesture, and that is a property of the device, not of the viewport.
 */
export function AppShell(props: ShellProps) {
  const {
    conversations,
    activeId,
    projects,
    activeProjectId,
    page,
    settingsTab,
    pendingDraft,
    pendingTurn,
    headerTitle,
    canDragWindow,
    onSelect,
    onOpenInSplit,
    onCreate,
    onCreateInPane,
    onDelete,
    onRename,
    onTogglePin,
    onToggleArchive,
    onMoveToProject,
    onSelectProject,
    onCreateProject,
    onCreateHostedSession,
    onDeleteProject,
    onRenameProject,
    onOpenSettings,
    onCloseSettings,
    onOpenBoard,
    onCloseBoard,
    onOpenStudio,
    onCloseStudio,
    onSettingsTabChange,
    onCreateWithDraft,
    onCreateWithDraftInPane,
    onInitialDraftConsumed,
  } = props

  // Controlled on purpose. Left uncontrolled, the old provider wrote the state
  // to a `sidebar_state` cookie on every toggle — a Next.js convention, useless
  // here (nothing reads it back) and one more thing to have an opinion about
  // under a custom protocol. Persisting the state is a store field if we ever
  // want it.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [sessionPicker, setSessionPicker] = useState<SessionPickerRequest | null>(null)
  const [remotePickerOpen, setRemotePickerOpen] = useState(false)
  const [newHostedSession, setNewHostedSession] = useState<NewHostedSessionRequest | null>(null)
  const [inboxOpen, setInboxOpen] = useState(false)
  const [settingsHistoryClaimed, setSettingsHistoryClaimed] = useState(true)
  // Local state, not a store field. Its lifetime would be identical either way
  // — neither survives a reload — and a width in the store would be written on
  // every frame of a drag, with the transcript subscribed to the same store.
  // Resizable keeps the width itself for as long as the panel is open, which is
  // the only span over which it means anything.
  const [changesOpen, setChangesOpen] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [trailRegistration, setTrailRegistration] = useState<HeaderTrailRegistration | null>(null)
  const { t } = useTranslation()

  const headerTrailContext = useMemo(
    () => ({
      set(owner: symbol, trail: HeaderTrail | null) {
        setTrailRegistration((current) => {
          if (trail === null) {
            return current?.owner === owner ? null : current
          }
          if (
            current?.owner === owner &&
            current.trail.pop === trail.pop &&
            current.trail.popTo === trail.popTo &&
            sameHeaderTrailSegments(current.trail.segments, trail.segments)
          ) {
            return current
          }
          return { owner, trail }
        })
      },
    }),
    [],
  )
  const { confirm, confirmDialog } = useConfirm()
  const settingsDirty = useSettingsTabDirty(settingsTab)
  const platform = usePlatform()
  const pageHeadingRef = useRef<HTMLHeadingElement>(null)
  const previousPageRef = useRef(page)
  const activeReviewId = usePlanReviewStore((state) => state.activeReviewId)
  // Every way out of a plan review asks it first: it may hold a draft whose
  // save failed. Also owns the review's back-gesture level and focus return.
  const leavePlanReview = usePlanReviewNavigation()

  useEffect(() => {
    if (previousPageRef.current === page) return
    previousPageRef.current = page
    pageHeadingRef.current?.focus({ preventScroll: true })
  }, [page])

  useEffect(() => {
    useSplitLayoutStore.getState().syncFromActiveId(activeId)
  }, [activeId])

  // `ignoreInInput: false` on purpose, and it is the only shortcut that gets
  // it: wanting to jump somewhere else in the middle of writing a message is
  // exactly the moment this exists for.
  useHotkey('mod+k', () => setPaletteOpen(true), { ignoreInInput: false })

  // Not folded into the `&&` below: short-circuiting past a hook call is how a
  // conditional hook gets written by accident.
  const isMobile = useIsMobile()
  // Nothing to list without a conversation, and no room to list it in below
  // `md` — the panel would leave the transcript a column too narrow to read.
  // Unmounted rather than hidden with a class: a hidden panel still builds the
  // tree and subscribes to the session.
  const showChanges = changesOpen && activeId !== null && !isMobile
  const hasMobileSessionPage = isMobile && (remotePickerOpen || sessionPicker !== null || newHostedSession !== null)

  const requestLeaveSettings = useCallback(async () => {
    if (!settingsDirty) return true
    return confirm({ description: t('settings.unsavedChanges'), confirmLabel: t('common.discardChanges') })
  }, [confirm, settingsDirty, t])

  const changeSettingsTab = useCallback(
    async (tab: typeof settingsTab) => {
      if (tab === settingsTab) return true
      if (!(await requestLeaveSettings())) return false
      clearSettingsTabDirty(settingsTab)
      onSettingsTabChange(tab)
      return true
    },
    [onSettingsTabChange, requestLeaveSettings, settingsTab],
  )

  const closeSettings = useCallback(async () => {
    if (!(await requestLeaveSettings())) return false
    clearSettingsTabDirty(settingsTab)
    onCloseSettings()
    return true
  }, [onCloseSettings, requestLeaveSettings, settingsTab])

  const selectConversation = useCallback(
    async (id: string) => {
      if (!(await leavePlanReview())) return false
      if (page === 'settings') {
        if (!(await requestLeaveSettings())) return false
        clearSettingsTabDirty(settingsTab)
      }
      onSelect(id)
      return true
    },
    [leavePlanReview, onSelect, page, requestLeaveSettings, settingsTab],
  )

  const openConversationInSplit = useCallback(
    async (id: string) => {
      if (!(await leavePlanReview())) return false
      if (page === 'settings') {
        if (!(await requestLeaveSettings())) return false
        clearSettingsTabDirty(settingsTab)
      }
      if (onOpenInSplit) {
        onOpenInSplit(id)
      } else {
        useSplitLayoutStore.getState().openInSplit(id)
        onSelect(id)
      }
      return true
    },
    [leavePlanReview, onOpenInSplit, onSelect, page, requestLeaveSettings, settingsTab],
  )

  useBackGesture()
  // Settings was a screen in the stack, and the back key left it. It is a page
  // now, so it has to claim its own level to keep doing that.
  useHistoryLevel(page === 'settings' && settingsHistoryClaimed, () => {
    void closeSettings().then((closed) => {
      if (closed || page !== 'settings') return
      // A popstate has already retired this history level. If the user keeps
      // editing, toggle the mirrored state so useHistoryLevel claims it again.
      setSettingsHistoryClaimed(false)
      requestAnimationFrame(() => setSettingsHistoryClaimed(true))
    })
  })

  // The board is a page beside the chat, as settings is: the back gesture
  // leaves it, and reaching it from settings asks about unsaved work first.
  useHistoryLevel(page === 'board', onCloseBoard)
  useHistoryLevel(page === 'studio', onCloseStudio)

  // Mobile drawer: back gesture closes it before leaving the app.
  useHistoryLevel(drawerOpen, () => setDrawerOpen(false))

  // Fast-path synchronous handover when no leave guard needs to prompt: closing
  // a mobile drawer or command palette and opening the next page then land in
  // the same commit, reusing the history entry with no `go(-1)` round-trip.
  const openBoard = () => {
    if (usePlanReviewStore.getState().activeReviewId === null && (page !== 'settings' || !settingsDirty)) {
      if (page === 'settings') clearSettingsTabDirty(settingsTab)
      onOpenBoard()
      return
    }
    void (async () => {
      if (!(await leavePlanReview())) return
      if (page === 'settings') {
        if (!(await requestLeaveSettings())) return
        clearSettingsTabDirty(settingsTab)
      }
      onOpenBoard()
    })()
  }

  const canHostSessions = platform !== 'android' || isRemote
  const boardTasks = useBoardStore((s) => s.tasks)
  const boardReviews = useBoardStore((s) => s.reviews)
  const boardIndexLoaded = useBoardStore((s) => s.indexLoaded)
  const [attachTarget, setAttachTarget] = useState<string | null>(null)
  const [attachError, setAttachError] = useState<string | null>(null)
  const [attachPending, setAttachPending] = useState(false)

  useEffect(() => {
    if (canHostSessions && !boardIndexLoaded) {
      void useBoardStore.getState().loadIndex()
    }
  }, [canHostSessions, boardIndexLoaded])

  const revealBoardTask = (taskId: string, stage: (typeof boardTasks)[number]['stage']) => {
    const board = useBoardStore.getState()
    board.setColumnOpen(stage, true)
    board.setExpanded(taskId, true)
    board.setFocused(taskId)
    void openBoard()
  }

  const attachConversation = async (conversationId: string, projectId: string | null): Promise<string | null> => {
    try {
      const task = await api.board.attachTask({
        conversation_id: conversationId,
        project_id: projectId,
        stage: 'running',
      })
      const board = useBoardStore.getState()
      await (board.loaded ? board.load() : board.loadIndex())
      if (projectId !== null) {
        await useConversationStore.getState().refreshConversations()
      }
      setActionError(null)
      board.setColumnOpen(task.stage, true)
      board.setFocused(task.id)
      return null
    } catch (error) {
      return String(error)
    }
  }

  const requestAttachToBoard = async (conversationId: string) => {
    if (!canHostSessions) return
    const existing = useBoardStore.getState().tasks.find((task) => task.conversation_id === conversationId)
    if (existing) {
      revealBoardTask(existing.id, existing.stage)
      return
    }
    const conv = conversations.find((c) => c.id === conversationId)
    if (!conv) return
    if (conv.agent_kind === 'remote_agent') {
      setActionError(t('board.attach.unsupportedRemote'))
      return
    }
    if (boardReviews.some((r) => r.conversation_id === conversationId)) {
      setActionError(t('board.attach.alreadyReviewTrack'))
      return
    }
    if (conv.project_id !== null) {
      const proj = projects.find((p) => p.id === conv.project_id)
      if (proj && proj.source_type !== 'local') {
        setActionError(t('board.attach.unsupportedChannel'))
        return
      }
      const failure = await attachConversation(conversationId, conv.project_id)
      if (failure) setActionError(t('board.attach.failed', { error: failure }))
      return
    }
    setAttachError(null)
    setAttachTarget(conversationId)
  }

  const activeConversation = activeId ? conversations.find((c) => c.id === activeId) : undefined
  const activeBoardTask = activeId ? boardTasks.find((task) => task.conversation_id === activeId) : undefined
  const activeCanAttachToBoard = Boolean(
    canHostSessions &&
    activeConversation &&
    activeConversation.agent_kind !== 'remote_agent' &&
    !boardReviews.some((r) => r.conversation_id === activeConversation.id) &&
    (activeConversation.project_id === null ||
      projects.find((p) => p.id === activeConversation.project_id)?.source_type === 'local'),
  )

  const openStudio = () => {
    if (usePlanReviewStore.getState().activeReviewId === null && (page !== 'settings' || !settingsDirty)) {
      if (page === 'settings') clearSettingsTabDirty(settingsTab)
      onOpenStudio()
      return
    }
    void (async () => {
      if (!(await leavePlanReview())) return
      if (page === 'settings') {
        if (!(await requestLeaveSettings())) return
        clearSettingsTabDirty(settingsTab)
      }
      onOpenStudio()
    })()
  }

  const openSettings = () => {
    if (usePlanReviewStore.getState().activeReviewId === null) {
      onOpenSettings()
      return
    }
    void leavePlanReview().then((left) => {
      if (left) onOpenSettings()
    })
  }

  const openSettingsTab = useCallback(
    (tab: typeof settingsTab) => {
      const needPlanGuard = usePlanReviewStore.getState().activeReviewId !== null
      const needSettingsGuard = page === 'settings' && tab !== settingsTab && settingsDirty
      if (!needPlanGuard && !needSettingsGuard) {
        if (tab !== settingsTab) {
          clearSettingsTabDirty(settingsTab)
          onSettingsTabChange(tab)
        }
        onOpenSettings()
        return
      }
      void (async () => {
        if (needPlanGuard && !(await leavePlanReview())) return
        if (page === 'settings') {
          if (!(await changeSettingsTab(tab))) return
        } else if (tab !== settingsTab) {
          clearSettingsTabDirty(settingsTab)
          onSettingsTabChange(tab)
        }
        onOpenSettings()
      })()
    },
    [changeSettingsTab, leavePlanReview, onOpenSettings, onSettingsTabChange, page, settingsDirty, settingsTab],
  )

  const commandShortcut =
    platform === null ? ['Ctrl/⌘', 'K'] : platform === 'macos' || platform === 'ios' ? ['⌘', 'K'] : ['Ctrl', 'K']
  const createConversation = useCallback(
    async (projectId?: string | null) => {
      if (!(await leavePlanReview())) return
      const leavesSettings = page === 'settings'
      if (leavesSettings) {
        if (!(await requestLeaveSettings())) return
      }
      setActionError(null)
      try {
        await onCreate(projectId)
        if (leavesSettings) clearSettingsTabDirty(settingsTab)
      } catch (error) {
        setActionError(t('sidebar.createConversationFailed', { error: String(error) }))
      }
    },
    [leavePlanReview, onCreate, page, requestLeaveSettings, settingsTab, t],
  )

  const createConversationInPane = useCallback(
    async (paneId: string, projectId?: string | null) => {
      if (!(await leavePlanReview())) return
      const leavesSettings = page === 'settings'
      if (leavesSettings) {
        if (!(await requestLeaveSettings())) return
      }
      setActionError(null)
      try {
        if (onCreateInPane) {
          await onCreateInPane(paneId, projectId)
        } else {
          await onCreate(projectId)
        }
        if (leavesSettings) clearSettingsTabDirty(settingsTab)
      } catch (error) {
        setActionError(t('sidebar.createConversationFailed', { error: String(error) }))
      }
    },
    [leavePlanReview, onCreate, onCreateInPane, page, requestLeaveSettings, settingsTab, t],
  )

  const createWithDraftInPane = useCallback(
    async (paneId: string, draft: Parameters<typeof onCreateWithDraft>[0]) => {
      if (onCreateWithDraftInPane) {
        await onCreateWithDraftInPane(paneId, draft)
      } else {
        await onCreateWithDraft(draft)
      }
    },
    [onCreateWithDraft, onCreateWithDraftInPane],
  )

  const effectivePendingTurn = useMemo(
    () => pendingTurn ?? (pendingDraft && activeId ? { conversationId: activeId, draft: pendingDraft } : null),
    [activeId, pendingDraft, pendingTurn],
  )

  const activeTrail = activeReviewId === null ? (trailRegistration?.trail ?? null) : null
  const hasTrail = activeTrail !== null && activeTrail.segments.length > 1
  const trailCurrentLabel = hasTrail ? activeTrail.segments[activeTrail.segments.length - 1].label : ''

  return (
    <>
      <a
        data-slot="skip-link"
        href="#main-content"
        onClick={(event) => {
          // Browser-dev uses the hash as its playground route and reloads on a
          // hashchange. A skip link is an in-page focus move, not navigation.
          event.preventDefault()
          document.getElementById('main-content')?.focus({ preventScroll: true })
        }}
        className="m-app-frame__skip-link"
      >
        {t('app.skipToContent')}
      </a>
      <div className="m-app-frame">
        <LibraryAppShell
          embedded
          variant="inset"
          brand={null}
          sidebarLabel={t('sidebar.label')}
          isCollapsible
          isCollapsed={sidebarCollapsed}
          onCollapsedChange={setSidebarCollapsed}
          showMobileBar={false}
          isDrawerOpen={drawerOpen}
          onDrawerOpenChange={setDrawerOpen}
          navigation={
            <AppSidebar
              conversations={conversations}
              activeId={activeId}
              onSelect={(id) => void selectConversation(id)}
              onOpenInSplit={!isMobile ? (id) => void openConversationInSplit(id) : undefined}
              onCreate={createConversation}
              onOpenSearch={() => setPaletteOpen(true)}
              onOpenRemotePicker={() => setRemotePickerOpen(true)}
              onOpenSessionPicker={canHostSessions ? setSessionPicker : undefined}
              onOpenNewHostedSession={canHostSessions && isMobile ? setNewHostedSession : undefined}
              onActionError={setActionError}
              onDelete={onDelete}
              page={page}
              onOpenBoard={openBoard}
              onAttachToBoard={canHostSessions ? (id) => void requestAttachToBoard(id) : undefined}
              onOpenStudio={openStudio}
              onOpenSettings={openSettings}
              onCloseSettings={() => void closeSettings()}
              settingsTab={settingsTab}
              onSettingsTabChange={(tab) => void changeSettingsTab(tab)}
              projects={projects}
              activeProjectId={activeProjectId}
              onSelectProject={onSelectProject}
              onCreateProject={onCreateProject}
              onCreateHostedSession={onCreateHostedSession}
              onRename={onRename}
              onTogglePin={onTogglePin}
              onToggleArchive={onToggleArchive}
              onMoveToProject={onMoveToProject}
              onDeleteProject={onDeleteProject}
              onRenameProject={onRenameProject}
              isCollapsed={sidebarCollapsed}
              isDrawerOpen={drawerOpen}
              onDrawerOpenChange={setDrawerOpen}
            />
          }
        >
          <div className="m-app-frame__stage">
            <header
              data-slot="app-header"
              className="m-app-frame__header"
              data-tauri-drag-region={canDragWindow ? '' : undefined}
            >
              {hasTrail ? (
                <>
                  {/* Distinct key from the drawer toggle: Button plays a popLayout
                  icon-swap when a reused instance changes `icon`, which would
                  animate ArrowLeft out of the hidden `display: none` Menu button. */}
                  <TooltipTrigger key="header-back">
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<ArrowLeft />}
                      aria-label={t('common.back')}
                      onPress={() => void activeTrail.pop()}
                      data-slot="app-header-back"
                      className="m-app-frame__back-button"
                    />
                    <Tooltip placement="bottom">{t('common.back')}</Tooltip>
                  </TooltipTrigger>
                  <PathBar
                    segments={activeTrail.segments}
                    onNavigate={(id) => {
                      const target = activeTrail.segments.findIndex((segment) => segment.id === id)
                      if (target >= 0 && target < activeTrail.segments.length - 1) {
                        void activeTrail.popTo(target)
                      }
                    }}
                    className="m-app-frame__path"
                  />
                  <span
                    data-slot="app-trail-current"
                    onPointerEnter={titleIfTruncated}
                    className="m-app-frame__trail-current"
                  >
                    {trailCurrentLabel}
                  </span>
                </>
              ) : (
                <>
                  <TooltipTrigger key="header-drawer">
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<Menu />}
                      aria-label={t('sidebar.toggle')}
                      aria-expanded={drawerOpen}
                      onPress={() => setDrawerOpen(!drawerOpen)}
                      className="m-app-frame__drawer-toggle"
                    />
                    <Tooltip placement="bottom">{t('sidebar.toggle')}</Tooltip>
                  </TooltipTrigger>
                  <h1
                    data-slot="app-title"
                    onPointerEnter={titleIfTruncated}
                    ref={pageHeadingRef}
                    tabIndex={-1}
                    className="m-app-frame__title"
                  >
                    {headerTitle}
                  </h1>
                </>
              )}
              <RemoteStatus />
              <div data-slot="app-header-actions" className="m-app-frame__actions">
                {!isMobile && page === 'chat' && !activeReviewId && <SplitLayoutMenu />}
                {/* Only where the panel it toggles can open. */}
                {activeId && !isMobile && page === 'chat' && !activeReviewId && (
                  <>
                    {activeCanAttachToBoard && (
                      <TooltipTrigger>
                        <Button
                          icon={<LayoutDashboard />}
                          size="sm"
                          variant="ghost"
                          aria-label={activeBoardTask ? t('board.attach.openOnBoard') : t('board.attach.action')}
                          aria-pressed={Boolean(activeBoardTask)}
                          onPress={() => void requestAttachToBoard(activeId)}
                        />
                        <Tooltip placement="bottom">
                          {activeBoardTask ? t('board.attach.openOnBoard') : t('board.attach.action')}
                        </Tooltip>
                      </TooltipTrigger>
                    )}
                    <TooltipTrigger>
                      <Button
                        icon={<FolderTree />}
                        size="sm"
                        variant="ghost"
                        aria-label={t('chat.changes.toggle')}
                        // The library has no icon-only toggle yet (Yuerchu/ui#565): the
                        // state reaches assistive technology, not the screen.
                        aria-pressed={changesOpen}
                        onPress={() => setChangesOpen((open) => !open)}
                      />
                      <Tooltip placement="bottom">{t('chat.changes.toggle')}</Tooltip>
                    </TooltipTrigger>
                  </>
                )}
                <TooltipTrigger>
                  <Button
                    icon={<Search />}
                    size="sm"
                    variant="ghost"
                    aria-label={t('palette.title')}
                    aria-keyshortcuts="Meta+K Control+K"
                    onPress={() => setPaletteOpen(true)}
                  />
                  <Tooltip placement="bottom">
                    {t('palette.title')}
                    <span className="m-app-shell__shortcut">
                      <Kbd keys={commandShortcut} />
                    </span>
                  </Tooltip>
                </TooltipTrigger>
                {/* Rightmost, and in the header rather than the sidebar so it is
                there with the sidebar collapsed. The floating stack shows the
                front of the same queue; this is all of it. */}
                <NotificationInbox
                  onSelect={selectConversation}
                  transcriptInert={page !== 'chat' || activeReviewId !== null || hasMobileSessionPage}
                  boardOpen={page === 'board'}
                  isOpen={inboxOpen}
                  onOpenChange={setInboxOpen}
                />
              </div>
            </header>
            {actionError && (
              <div data-slot="app-action-error" className="m-app-frame__action-error">
                <Alert tone="danger" shouldAnnounce onDismiss={() => setActionError(null)}>
                  {actionError}
                </Alert>
              </div>
            )}

            {/* The conversation stays mounted under the settings page rather than
            being swapped out for it. Unmounting `ChatView` would take the draft
            in the composer and the transcript's scroll position with it, and
            coming back to a cleared composer reads as data loss.

            `inert` rather than `hidden`: the transcript's scroller measures
            itself every frame and watches intersections, and `display: none`
            collapses all of that to zero, so restoring it jumps back to the
            top. Inert keeps the layout exactly where it was while taking the
            subtree out of reach of focus and pointers. */}
            <HeaderTrailProvider value={headerTrailContext}>
              <main data-slot="app-main" id="main-content" tabIndex={-1} className="m-app-frame__main">
                <div
                  data-slot="app-chat-layer"
                  className="m-app-frame__chat-layer"
                  inert={page !== 'chat' || activeReviewId !== null || hasMobileSessionPage || undefined}
                >
                  {/* The split lives inside the chat branch, not around it: `<main>`
                is the positioned box the settings layer covers, and a group
                that enclosed both would have the settings page inside a panel
                it has no business being in. */}
                  {(() => {
                    const workspace = (
                      <SplitWorkspace
                        conversations={conversations}
                        activeId={activeId}
                        activeProjectId={activeProjectId}
                        pendingTurn={effectivePendingTurn}
                        isMobile={isMobile}
                        onInitialDraftConsumed={onInitialDraftConsumed}
                        onCreateInPane={createConversationInPane}
                        onCreateWithDraftInPane={createWithDraftInPane}
                        onOpenSettingsTab={openSettingsTab}
                        onSplitBlocked={setActionError}
                      />
                    )
                    return showChanges && activeId ? (
                      <ResizablePanels
                        orientation="horizontal"
                        {...CHANGES_SPLIT}
                        aria-label={t('chat.changes.title')}
                        className="m-app-frame__split"
                      >
                        {[
                          workspace,
                          <ChangesPanel
                            key="changes"
                            conversationId={activeId}
                            onClose={() => setChangesOpen(false)}
                          />,
                        ]}
                      </ResizablePanels>
                    ) : (
                      workspace
                    )
                  })()}
                </div>

                {/* Full-bleed `--background` layer over the inset chat frame. */}
                {page === 'settings' && (
                  <div data-slot="settings-layer" className="m-app-layer">
                    {/* No spinner: the chunk is on local disk and resolves within a
                  frame or two, where a flash of "loading" would read as jank. */}
                    <Suspense fallback={null}>
                      {/* `onSelect` is the existing navigation boundary: it changes
                    the active conversation and closes settings in one action. */}
                      <SettingsPage activeTab={settingsTab} onOpenConversation={(id) => void selectConversation(id)} />
                    </Suspense>
                  </div>
                )}
                {page === 'board' && (
                  <div data-slot="board-layer" className="m-app-layer">
                    <Suspense fallback={null}>
                      {/* Opening a card's conversation is the ordinary navigation:
                    it selects the conversation and leaves the board. */}
                      <BoardPage onOpenConversation={(id) => void selectConversation(id)} />
                    </Suspense>
                  </div>
                )}
                {page === 'studio' && (
                  <div data-slot="studio-layer" className="m-app-layer">
                    <Suspense fallback={null}>
                      <StudioPage onOpenModelsSettings={() => openSettingsTab('models')} />
                    </Suspense>
                  </div>
                )}
                {isMobile && remotePickerOpen && (
                  <div data-slot="remote-session-layer" className="m-app-layer" data-front>
                    <RemoteSessionPicker
                      isOpen
                      presentation="page"
                      onOpenChange={setRemotePickerOpen}
                      onOpenConversation={(id) => void selectConversation(id)}
                      onOpenSettings={() => openSettingsTab('remote_agents')}
                    />
                  </div>
                )}
                {isMobile && sessionPicker && (
                  <div data-slot="claude-session-layer" className="m-app-layer" data-front>
                    <ClaudeSessionPicker
                      isOpen
                      presentation="page"
                      onOpenChange={(open) => {
                        if (!open) setSessionPicker(null)
                      }}
                      mode={sessionPicker.mode}
                      conversationId={sessionPicker.conversationId}
                      initialAgentId={sessionPicker.initialAgentId}
                      initialFolder={sessionPicker.initialFolder}
                      projects={projects}
                      onOpenConversation={(id) => void selectConversation(id)}
                    />
                  </div>
                )}
                {isMobile && newHostedSession && (
                  <div data-slot="hosted-session-layer" className="m-app-layer" data-front>
                    <NewHostedSessionPage
                      isOpen
                      onOpenChange={(open) => {
                        if (!open) setNewHostedSession(null)
                      }}
                      initialAgentId={newHostedSession.initialAgentId}
                      initialFolder={newHostedSession.initialFolder}
                      onCreateHostedSession={onCreateHostedSession}
                    />
                  </div>
                )}
                {activeReviewId && (
                  <div data-slot="plan-review-layer" className="m-app-layer" data-front>
                    <Suspense fallback={null}>
                      <PlanReviewPage
                        key={activeReviewId}
                        reviewId={activeReviewId}
                        onClose={() => void leavePlanReview()}
                      />
                    </Suspense>
                  </div>
                )}
              </main>
            </HeaderTrailProvider>
          </div>

          {/* Outside `Sidebar.Main`, beside the palette: its viewport is portalled and `fixed`, and
          what it draws is about no particular pane. It sits above the settings
          layer by z-index, which is right — a conversation stopping on a
          permission prompt is not something being in settings should hide. */}
          <ApprovalNotifications
            onSelect={selectConversation}
            transcriptInert={page !== 'chat' || activeReviewId !== null || hasMobileSessionPage}
            boardOpen={page === 'board'}
            inboxOpen={inboxOpen}
          />
          {/* The library's Toast region: the undo offer is the first thing to use it. */}
          <ToastRegion />

          <CommandPalette
            isOpen={paletteOpen}
            onOpenChange={setPaletteOpen}
            conversations={conversations}
            projects={projects}
            onSelectConversation={(id) => void selectConversation(id)}
            onSelectProject={onSelectProject}
            onOpenSettingsTab={openSettingsTab}
            onCreate={createConversation}
          />
          <AttachBoardDialog
            isOpen={attachTarget !== null}
            onOpenChange={(open) => {
              if (!open) {
                setAttachTarget(null)
                setAttachError(null)
              }
            }}
            projects={projects}
            error={attachError}
            isPending={attachPending}
            onSelectProject={async (projectId) => {
              if (!attachTarget || attachPending) return false
              setAttachPending(true)
              setAttachError(null)
              const failure = await attachConversation(attachTarget, projectId)
              setAttachPending(false)
              if (failure) {
                setAttachError(t('board.attach.failed', { error: failure }))
                return false
              }
              return true
            }}
          />
          {!isMobile && sessionPicker && (
            <ClaudeSessionPicker
              isOpen
              presentation="dialog"
              onOpenChange={(open) => {
                if (!open) setSessionPicker(null)
              }}
              mode={sessionPicker.mode}
              conversationId={sessionPicker.conversationId}
              initialAgentId={sessionPicker.initialAgentId}
              initialFolder={sessionPicker.initialFolder}
              projects={projects}
              onOpenConversation={(id) => void selectConversation(id)}
            />
          )}
          {!isMobile && remotePickerOpen && (
            <RemoteSessionPicker
              isOpen
              presentation="dialog"
              onOpenChange={setRemotePickerOpen}
              onOpenConversation={(id) => void selectConversation(id)}
              onOpenSettings={() => openSettingsTab('remote_agents')}
            />
          )}
          {confirmDialog}
        </LibraryAppShell>
      </div>
    </>
  )
}
