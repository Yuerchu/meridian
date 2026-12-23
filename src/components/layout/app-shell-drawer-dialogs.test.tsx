import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import i18n from '@/i18n'
import { useBoardStore } from '@/stores/board-store'
import { AppShell } from './app-shell'
import type { ShellProps } from './shell-props'

const viewportMocks = vi.hoisted(() => ({
  isMobile: true,
}))

const apiMocks = vi.hoisted(() => ({
  listAdapters: vi.fn(),
  getAuthStatus: vi.fn(),
  listAcpAgents: vi.fn(),
  listAcpSessions: vi.fn(),
}))

vi.mock('@/api', () => ({
  api: {
    platform: {
      getInfo: () => Promise.resolve('windows'),
    },
    conversations: {
      list: () => Promise.resolve([]),
    },
    acp: {
      listAgents: () => apiMocks.listAcpAgents(),
      listSessions: () => apiMocks.listAcpSessions(),
    },
    remoteAgents: {
      listAdapters: () => apiMocks.listAdapters(),
      getAuthStatus: () => apiMocks.getAuthStatus(),
      listAgents: () => Promise.resolve({ items: [], total: 0 }),
      listSessions: () => Promise.resolve({ items: [], total: 0 }),
    },
  },
}))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn() }))
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => viewportMocks.isMobile }))
vi.mock('@/hooks/use-platform', () => ({ usePlatform: () => 'windows' }))
vi.mock('./approval-notifications', () => ({ ApprovalNotifications: () => null }))
vi.mock('./notification-inbox', () => ({ NotificationInbox: () => null }))
vi.mock('./remote-status', () => ({ RemoteStatus: () => null }))
vi.mock('./conversation-indicator', () => ({ ConversationIndicator: () => null }))
vi.mock('@/components/chat/changes-panel', () => ({ ChangesPanel: () => null }))
vi.mock('@/components/chat/chat-view', () => ({ ChatView: () => null }))
vi.mock('@/components/chat/empty-state', () => ({ EmptyState: () => null }))
vi.mock('@/components/settings', () => ({ default: () => null }))

function installViewport(narrow: boolean) {
  viewportMocks.isMobile = narrow
  return vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        matches: narrow && query.includes('width < 768px'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }) as unknown as MediaQueryList,
  )
}

function renderShell(overrides: Partial<ShellProps> = {}) {
  const props: ShellProps = {
    conversations: [],
    activeId: null,
    projects: [],
    activeProjectId: null,
    page: 'chat',
    settingsTab: 'provider',
    pendingDraft: null,
    headerTitle: 'Meridian',
    canDragWindow: false,
    onSelect: vi.fn(),
    onCreate: vi.fn().mockResolvedValue(undefined),
    onDelete: vi.fn().mockResolvedValue(undefined),
    onRename: vi.fn().mockResolvedValue(undefined),
    onTogglePin: vi.fn().mockResolvedValue(undefined),
    onSelectProject: vi.fn(),
    onCreateProject: vi.fn(),
    onCreateHostedSession: vi.fn().mockResolvedValue(null),
    onDeleteProject: vi.fn().mockResolvedValue(undefined),
    onRenameProject: vi.fn().mockResolvedValue(undefined),
    onOpenSettings: vi.fn(),
    onCloseSettings: vi.fn(),
    onOpenBoard: vi.fn(),
    onCloseBoard: vi.fn(),
    onOpenStudio: vi.fn(),
    onCloseStudio: vi.fn(),
    onToggleArchive: vi.fn().mockResolvedValue(undefined),
    onMoveToProject: vi.fn().mockResolvedValue(null),
    onSettingsTabChange: vi.fn(),
    onCreateWithDraft: vi.fn().mockResolvedValue(undefined),
    onInitialDraftConsumed: vi.fn(),
    ...overrides,
  }
  render(<AppShell {...props} />)
  return props
}

describe('AppShell session creation and import surfaces', () => {
  let matchMediaSpy: ReturnType<typeof installViewport>

  beforeAll(async () => {
    await i18n.changeLanguage('zh-CN')
  })

  beforeEach(() => {
    matchMediaSpy = installViewport(true)
    useBoardStore.setState({ indexLoaded: true, tasks: [], reviews: [] })
    apiMocks.listAdapters.mockReset().mockResolvedValue([
      {
        id: 'foxline',
        display_name: 'Foxline',
        auth_kind: 'oauth_device',
        base_url: null,
      },
    ])
    apiMocks.getAuthStatus.mockReset().mockResolvedValue({
      adapter_kind: 'foxline',
      state: 'signed_out',
      account: null,
      active_challenge: null,
      detail: null,
    })
    apiMocks.listAcpAgents.mockReset().mockResolvedValue([])
    apiMocks.listAcpSessions.mockReset().mockResolvedValue([])
  })

  afterEach(() => {
    matchMediaSpy.mockRestore()
  })

  it('opens RemoteSessionPicker as a dedicated page on mobile after dismissing the sidebar drawer', async () => {
    const user = userEvent.setup()
    const props = renderShell()

    await user.click(screen.getByRole('button', { name: i18n.t('sidebar.toggle') }))
    const drawer = await screen.findByRole('dialog', { name: i18n.t('sidebar.label') })

    await user.click(within(drawer).getByRole('button', { name: i18n.t('sidebar.newChatMore') }))
    await user.click(await screen.findByRole('menuitem', { name: i18n.t('sidebar.newRemoteAgentSession') }))

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: i18n.t('sidebar.label') })).not.toBeInTheDocument()
    })
    expect(screen.queryByRole('dialog', { name: i18n.t('remotePicker.heading') })).not.toBeInTheDocument()
    const page = await screen.findByRole('region', { name: i18n.t('remotePicker.heading') })
    expect(await within(page).findByText(i18n.t('remotePicker.signInRequired'))).toBeInTheDocument()
    expect(screen.getByRole('button', { name: i18n.t('common.back') })).toBeInTheDocument()

    await user.click(within(page).getByRole('button', { name: i18n.t('remotePicker.openSettings') }))
    expect(props.onSettingsTabChange).toHaveBeenCalledWith('remote_agents')
    expect(props.onOpenSettings).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: i18n.t('remotePicker.heading') })).not.toBeInTheDocument()
    })
  })

  it('opens ClaudeSessionPicker as a dedicated page on mobile and closes via the header back button', async () => {
    const user = userEvent.setup()
    renderShell()

    await user.click(screen.getByRole('button', { name: i18n.t('sidebar.toggle') }))
    const drawer = await screen.findByRole('dialog', { name: i18n.t('sidebar.label') })

    await user.click(within(drawer).getByRole('button', { name: i18n.t('sidebar.newChatMore') }))
    await user.click(await screen.findByRole('menuitem', { name: i18n.t('sidebar.importHostedSession') }))

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: i18n.t('sidebar.label') })).not.toBeInTheDocument()
    })
    expect(screen.queryByRole('dialog', { name: i18n.t('sessionPicker.importHeading') })).not.toBeInTheDocument()
    expect(await screen.findByRole('region', { name: i18n.t('sessionPicker.importHeading') })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: i18n.t('common.back') }))
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: i18n.t('sessionPicker.importHeading') })).not.toBeInTheDocument()
    })
  })

  it('opens NewHostedSessionPage on mobile and submits the chosen workspace path', async () => {
    const user = userEvent.setup()
    const props = renderShell()

    await user.click(screen.getByRole('button', { name: i18n.t('sidebar.toggle') }))
    const drawer = await screen.findByRole('dialog', { name: i18n.t('sidebar.label') })

    await user.click(within(drawer).getByRole('button', { name: i18n.t('sidebar.newChatMore') }))
    await user.click(await screen.findByRole('menuitem', { name: i18n.t('sidebar.newHostedSession') }))

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: i18n.t('sidebar.label') })).not.toBeInTheDocument()
    })
    const page = await screen.findByRole('region', { name: i18n.t('sidebar.newHostedSession') })
    await user.type(within(page).getByRole('textbox', { name: i18n.t('sidebar.hostPath') }), '/code/demo')
    await user.click(within(page).getByRole('button', { name: i18n.t('sidebar.startHostedSession') }))

    expect(props.onCreateHostedSession).toHaveBeenCalledWith('/code/demo', null)
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: i18n.t('sidebar.newHostedSession') })).not.toBeInTheDocument()
    })
  })

  it('keeps RemoteSessionPicker as a modal dialog on desktop viewports', async () => {
    matchMediaSpy.mockRestore()
    matchMediaSpy = installViewport(false)
    const user = userEvent.setup()
    renderShell()

    await user.click(screen.getByRole('button', { name: i18n.t('sidebar.newChatMore') }))
    await user.click(await screen.findByRole('menuitem', { name: i18n.t('sidebar.newRemoteAgentSession') }))

    expect(await screen.findByRole('dialog', { name: i18n.t('remotePicker.heading') })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: i18n.t('remotePicker.heading') })).not.toBeInTheDocument()
  })
})
