import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert } from '@/components/yuerchu-ui/components/alert/alert'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { AppShell } from '@/components/layout/app-shell'
import { GlobalAcpAuthHost } from '@/components/acp/acp-auth-dialog'
import { VaultLockScreen } from '@/components/vault/vault-lock-screen'
import type { Page, ShellProps } from '@/components/layout/shell-props'
import { settingsTabLabelKey, type SettingsTab } from '@/components/settings/tabs'
import { api } from '@/api'
import { listen } from '@/lib/transport'
import { wipeSensitiveStores } from '@/lib/vault-reset'
import { useContextMenuGuard } from '@/hooks/use-context-menu-guard'
import { useAndroidInsets } from '@/hooks/use-android-insets'
import { usePlatform } from '@/hooks/use-platform'
import { useGlobalEventListener } from '@/hooks/use-global-event-listener'
import { useConversationStore } from '@/stores/conversation-store'
import { useSplitLayoutStore } from '@/stores/split-layout-store'
import { useUndoStore } from '@/stores/undo-store'
import type { InitialTurnDraft } from '@/components/chat/conversation-draft'
import type { ConversationInfoResponse, VaultStatusInfoResponse } from '@/types'

/** How long to wait for a stopped turn to let go of its conversation before
 *  giving up and surfacing the refusal. */
const RELEASE_POLL_MS = 100
const RELEASE_ATTEMPTS = 20

function keepConversationLocally(conversation: ConversationInfoResponse) {
  useConversationStore.setState((state) => ({
    conversations: state.conversations.some((entry) => entry.id === conversation.id)
      ? state.conversations
      : [conversation, ...state.conversations],
  }))
}

async function deleteWhenFree(id: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await api.conversations.delete({ id })
      return
    } catch (err) {
      if (attempt >= RELEASE_ATTEMPTS) throw err
      await new Promise((resolve) => setTimeout(resolve, RELEASE_POLL_MS))
    }
  }
}

function UnlockedApp() {
  const { t } = useTranslation()
  useContextMenuGuard()
  useGlobalEventListener()
  useAndroidInsets()

  // Tauri injects its drag script unconditionally, but `start_dragging` is
  // `#[cfg(desktop)]` — on a phone every tap on the header invokes a command
  // that was never registered and rejects, and the script's
  // `stopImmediatePropagation` eats the mousedown on the way past. There is no
  // window to drag there anyway. `null` on the first frame counts as not
  // desktop: the attribute is cheaper to add late than to have acted on.
  const platform = usePlatform()
  const canDragWindow = platform !== null && platform !== 'android' && platform !== 'ios'

  const [page, setPage] = useState<Page>('chat')
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('provider')
  const [pendingTurn, setPendingTurn] = useState<{ conversationId: string; draft: InitialTurnDraft } | null>(null)

  const allConversations = useConversationStore((s) => s.conversations)
  // A conversation deleted with an undo offer standing is gone from every list
  // the shell draws — the sidebar, the palette, the header — before it is gone
  // from the store (`stores/undo-store.ts`).
  const hiddenConversations = useUndoStore((s) => s.hidden)
  const conversations = useMemo(
    () =>
      hiddenConversations.size === 0
        ? allConversations
        : allConversations.filter((c) => !hiddenConversations.has(c.id)),
    [allConversations, hiddenConversations],
  )
  const activeId = useConversationStore((s) => s.activeId)
  const projects = useConversationStore((s) => s.projects)
  const activeProjectId = useConversationStore((s) => s.activeProjectId)
  const storeSetActiveId = useConversationStore((s) => s.setActiveId)
  const storeSetActiveProjectId = useConversationStore((s) => s.setActiveProjectId)
  const refreshConversations = useConversationStore((s) => s.refreshConversations)
  const refreshProjects = useConversationStore((s) => s.refreshProjects)

  useEffect(() => {
    refreshProjects()
  }, [refreshProjects])

  // Once, not once per project: the list is every conversation now, and the
  // sidebar groups them itself.
  useEffect(() => {
    refreshConversations()
  }, [refreshConversations])

  useEffect(() => {
    useSplitLayoutStore.getState().syncFromActiveId(activeId)
  }, [activeId])

  const createConversationInTarget = useCallback(
    async (paneId: string | null, projectId?: string | null) => {
      // A per-group "+" names its project; the header row and every older caller
      // pass nothing and get the active project. Checked by type rather than
      // for `undefined` because two callers forward whatever their framework
      // hands them (`.then(onCreate)`, a menu's `onAction`) — anything that is
      // not a project id must mean "the default", not a garbage filing target.
      const target = typeof projectId === 'string' ? projectId : projectId === null ? null : activeProjectId
      const conv = await api.conversations.create({ title: null, project_id: target })
      try {
        await refreshConversations()
      } catch {
        // The row already exists. Treat a list refresh as cache repair rather
        // than creation failure, otherwise retrying from the shell duplicates it.
        keepConversationLocally(conv)
      }
      if (paneId) {
        useSplitLayoutStore.getState().openInPane(paneId, conv.id)
      } else {
        useSplitLayoutStore.getState().openInFocusedPane(conv.id)
      }
      setPage('chat')
    },
    [refreshConversations, activeProjectId],
  )

  const handleCreate = useCallback(
    (projectId?: string | null) => createConversationInTarget(null, projectId),
    [createConversationInTarget],
  )

  const handleCreateInPane = useCallback(
    (paneId: string, projectId?: string | null) => createConversationInTarget(paneId, projectId),
    [createConversationInTarget],
  )

  const createWithDraftInTarget = useCallback(
    async (paneId: string | null, draft: InitialTurnDraft) => {
      const conv = await api.conversations.create({ title: null, project_id: activeProjectId })
      const { settings } = draft
      // A welcome-page toolbar is real, not decorative. Persist every setting
      // that has a conversation column before the first turn starts; the model
      // and provider remain first-turn overrides and travel in `pendingTurn`.
      // Send them in one `update_conversation` call: the backend holds a
      // per-conversation mutation lease for turn-guarded fields, so parallel
      // updates on the same conversation fail with "a conversation update is in
      // progress".
      try {
        await api.conversations.update({
          id: conv.id,
          ...(settings.selectedAssistantId ? { assistant_id: settings.selectedAssistantId } : {}),
          thinking_level: settings.thinkingLevel === 'default' ? null : settings.thinkingLevel,
          fast_mode: settings.fastMode,
          mode: settings.mode === 'work' ? null : settings.mode,
          accept_edits: settings.acceptEdits,
        })
      } catch (settingsError) {
        // The row has no message yet. Remove that incomplete shell before
        // returning the intact draft to the welcome page, otherwise every
        // retry creates another orphaned conversation.
        let failure = settingsError
        try {
          await api.conversations.delete({ id: conv.id })
        } catch (cleanupError) {
          failure = new Error(`${String(settingsError)}; cleanup failed: ${String(cleanupError)}`)
        }
        try {
          await refreshConversations()
        } catch {
          // The original settings/cleanup error is the actionable one.
        }
        throw failure
      }
      // Prefer putting the real row in the store before ChatView mounts so its
      // persisted assistant/mode selectors are immediately authoritative. A
      // refresh failure is still presentation state: the draft seed below is
      // a complete fallback and must be allowed to start the valid conversation.
      try {
        await refreshConversations()
      } catch (err) {
        keepConversationLocally({
          ...conv,
          assistant_id: settings.selectedAssistantId ?? conv.assistant_id,
          thinking_level: settings.thinkingLevel === 'default' ? null : settings.thinkingLevel,
          fast_mode: settings.fastMode,
          mode: settings.mode === 'work' ? null : settings.mode,
          accept_edits: settings.acceptEdits,
        })
        console.error('Failed to refresh conversations', err)
      }
      setPendingTurn({ conversationId: conv.id, draft })
      if (paneId) {
        useSplitLayoutStore.getState().openInPane(paneId, conv.id)
      } else {
        useSplitLayoutStore.getState().openInFocusedPane(conv.id)
      }
      setPage('chat')
    },
    [refreshConversations, activeProjectId],
  )

  const handleCreateWithDraft = useCallback(
    (draft: InitialTurnDraft) => createWithDraftInTarget(null, draft),
    [createWithDraftInTarget],
  )

  const handleCreateWithDraftInPane = useCallback(
    (paneId: string, draft: InitialTurnDraft) => createWithDraftInTarget(paneId, draft),
    [createWithDraftInTarget],
  )

  const handleDelete = useCallback(
    async (id: string) => {
      const session = useConversationStore.getState().sessions[id]
      if (session?.streaming) {
        await api.chat.stop({ conversation_id: id, turn_id: session.activeTurnId })
        // A stop is a signal, not a join. The turn keeps writing until it
        // reaches its next await, and the backend refuses to delete a
        // conversation someone is still writing to — so wait for it to let go
        // rather than reporting a refusal the user can do nothing about. The
        // turn notices at its next await, which is immediate on every path
        // that matters; failing after that beats deleting the rows out from
        // under a runner that is still appending to them.
        await deleteWhenFree(id)
      } else {
        await api.conversations.delete({ id })
      }
      await refreshConversations()
      useConversationStore.getState().removeSession(id)
      useSplitLayoutStore.getState().removeConversation(id)
      // The open conversation now, not when the delete was asked for: an undo
      // offer sends this seconds later, by when the reader may have opened
      // something else.
      if (useConversationStore.getState().activeId === id) {
        storeSetActiveId(null)
      }
    },
    [refreshConversations, storeSetActiveId],
  )

  const handleSelect = useCallback((id: string) => {
    useSplitLayoutStore.getState().openInFocusedPane(id)
    setPage('chat')
  }, [])

  const handleOpenInSplit = useCallback((id: string) => {
    useSplitLayoutStore.getState().openInSplit(id)
    setPage('chat')
  }, [])

  const handleSelectProject = useCallback(
    (id: string | null) => {
      storeSetActiveProjectId(id)
    },
    [storeSetActiveProjectId],
  )

  const handleCreateProject = useCallback(
    async (name: string, path: string) => {
      const project = await api.projects.create({
        name,
        path,
        source_type: 'local',
        source_id: null,
        assistant_id: null,
        description: null,
      })
      try {
        await refreshProjects()
      } catch {
        // Creation is already committed. Keep the new row visible and resolve
        // successfully so retrying the form cannot create a duplicate project.
        useConversationStore.setState((state) => ({
          projects: state.projects.some((entry) => entry.id === project.id)
            ? state.projects
            : [...state.projects, project],
        }))
      }
    },
    [refreshProjects],
  )

  /**
   * Start a hosted session, and hand back what went wrong if it did.
   *
   * The adapter starts *before* the conversation exists, so this takes a few
   * seconds and can fail outright — `npx` not installed, the folder gone, the
   * agent not signed in. There is no conversation to hang that error on yet,
   * which is why it goes back to the form that asked rather than to a
   * transcript. `null` means it worked.
   */
  const handleCreateHostedSession = useCallback(
    async (cwd: string, agentId?: string | null): Promise<string | null> => {
      let conversationId: string
      try {
        conversationId = await api.acp.openSession({ cwd, agent_id: agentId ?? null })
      } catch (err) {
        return String(err)
      }
      try {
        await refreshConversations()
      } catch {
        // The hosted process and its conversation already exist. Navigation by
        // id still works; a later refresh repairs the sidebar cache.
      }
      useSplitLayoutStore.getState().openInFocusedPane(conversationId)
      setPage('chat')
      return null
    },
    [refreshConversations],
  )

  const handleRename = useCallback(
    async (id: string, newTitle: string) => {
      await api.conversations.update({ id, title: newTitle })
      await refreshConversations()
    },
    [refreshConversations],
  )

  const handleTogglePin = useCallback(
    async (id: string) => {
      const conv = conversations.find((c) => c.id === id)
      if (!conv) return
      await api.conversations.update({ id, is_pinned: !conv.is_pinned })
      await refreshConversations()
    },
    [conversations, refreshConversations],
  )

  const handleToggleArchive = useCallback(
    async (id: string) => {
      const conv = conversations.find((c) => c.id === id)
      if (!conv) return
      const updated = await api.conversations.update({ id, is_archived: !conv.is_archived })
      await refreshConversations()
      if (updated.is_archived) {
        const split = useSplitLayoutStore.getState()
        const wasSingle = split.root.type === 'leaf'
        split.removeConversation(id)
        if (wasSingle && id === activeId) {
          const next = conversations.find((c) => c.id !== id && !c.is_archived)
          split.openInFocusedPane(next?.id ?? null)
        }
      }
    },
    [activeId, conversations, refreshConversations],
  )

  const handleMoveToProject = useCallback(
    async (id: string, projectId: string | null): Promise<string | null> => {
      try {
        await api.conversations.update({ id, project_id: projectId })
        await refreshConversations()
        return null
      } catch (err) {
        return String(err)
      }
    },
    [refreshConversations],
  )

  const handleDeleteProject = useCallback(
    async (id: string) => {
      await api.projects.delete({ id })
      await refreshProjects()
      if (activeProjectId === id) {
        storeSetActiveProjectId(null)
      }
    },
    [refreshProjects, activeProjectId, storeSetActiveProjectId],
  )

  const handleRenameProject = useCallback(
    async (id: string, newName: string) => {
      await api.projects.update({ id, name: newName })
      await refreshProjects()
    },
    [refreshProjects],
  )

  const activeConversation = conversations.find((c) => c.id === activeId)
  const activeProject = projects.find((p) => p.id === activeProjectId)
  const appName = t('app.name')
  const headerTitle =
    page === 'settings'
      ? t(settingsTabLabelKey(settingsTab))
      : page === 'board'
        ? t('board.title')
        : page === 'studio'
          ? t('studio.title')
          : (activeConversation?.title ?? activeProject?.name ?? appName)

  useEffect(() => {
    document.title = headerTitle === appName ? appName : `${headerTitle} — ${appName}`
  }, [appName, headerTitle])

  const handleInitialDraftConsumed = useCallback(() => setPendingTurn(null), [])

  const shellProps: ShellProps = {
    conversations,
    activeId,
    projects,
    activeProjectId,
    page,
    settingsTab,
    pendingDraft: pendingTurn?.conversationId === activeId ? pendingTurn.draft : null,
    pendingTurn,
    headerTitle,
    canDragWindow,
    onSelect: handleSelect,
    onOpenInSplit: handleOpenInSplit,
    onCreate: handleCreate,
    onCreateInPane: handleCreateInPane,
    onDelete: handleDelete,
    onRename: handleRename,
    onTogglePin: handleTogglePin,
    onToggleArchive: handleToggleArchive,
    onMoveToProject: handleMoveToProject,
    onSelectProject: handleSelectProject,
    onCreateProject: handleCreateProject,
    onCreateHostedSession: handleCreateHostedSession,
    onDeleteProject: handleDeleteProject,
    onRenameProject: handleRenameProject,
    onOpenSettings: () => setPage('settings'),
    onCloseSettings: () => setPage('chat'),
    onOpenBoard: () => setPage('board'),
    onCloseBoard: () => setPage('chat'),
    onOpenStudio: () => setPage('studio'),
    onCloseStudio: () => setPage('chat'),
    onSettingsTabChange: setSettingsTab,
    onCreateWithDraft: handleCreateWithDraft,
    onCreateWithDraftInPane: handleCreateWithDraftInPane,
    onInitialDraftConsumed: handleInitialDraftConsumed,
  }

  return (
    <>
      <AppShell {...shellProps} />
      <GlobalAcpAuthHost />
    </>
  )
}

function App() {
  const { t } = useTranslation()
  const hasVaultApi = typeof api.vault?.getStatus === 'function'
  const [vaultStatus, setVaultStatus] = useState<VaultStatusInfoResponse | null>(null)
  const [vaultLoadError, setVaultLoadError] = useState<string | null>(null)
  const [vaultChecked, setVaultChecked] = useState(!hasVaultApi)

  const refreshVaultStatus = useCallback(async () => {
    if (!hasVaultApi) {
      setVaultChecked(true)
      return
    }
    try {
      const next = await api.vault.getStatus()
      if (next.session_state !== 'unlocked') {
        wipeSensitiveStores()
      }
      setVaultLoadError(null)
      setVaultStatus(next)
    } catch (err: unknown) {
      setVaultLoadError(String(err))
    } finally {
      setVaultChecked(true)
    }
  }, [hasVaultApi])

  useEffect(() => {
    void refreshVaultStatus()
  }, [refreshVaultStatus])

  useEffect(() => {
    if (!hasVaultApi) return
    let active = true
    const unlistenPromise = listen('vault-state-changed', (event) => {
      if (!active) return
      if (event.payload.state !== 'unlocked') {
        wipeSensitiveStores()
        setVaultStatus((prev) =>
          prev
            ? {
                ...prev,
                session_state: event.payload.state,
                lock_reason: event.payload.lock_reason,
                recovery_reason: event.payload.recovery_reason,
              }
            : prev,
        )
      }
      void refreshVaultStatus()
    }).catch(() => () => {})

    return () => {
      active = false
      void unlistenPromise.then((unlisten) => unlisten())
    }
  }, [hasVaultApi, refreshVaultStatus])

  if (!vaultChecked) {
    return null
  }

  if (vaultLoadError !== null && vaultStatus === null) {
    return (
      <main className="m-vault-screen">
        <section className="m-vault-screen__card">
          <Alert tone="danger" shouldAnnounce heading={t('settings.security.loadError')}>
            {vaultLoadError}
          </Alert>
          <div className="m-vault-screen__actions">
            <Button variant="primary" onPress={() => void refreshVaultStatus()}>
              {t('common.retry')}
            </Button>
          </div>
        </section>
      </main>
    )
  }

  if (vaultStatus && vaultStatus.session_state !== 'unlocked') {
    return (
      <VaultLockScreen
        status={vaultStatus}
        onUnlocked={(next) => {
          setVaultLoadError(null)
          setVaultStatus(next)
        }}
      />
    )
  }

  return <UnlockedApp />
}

export default App
