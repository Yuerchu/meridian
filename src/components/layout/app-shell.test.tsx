import { act, render, screen, waitFor } from '@testing-library/react'

import { AppShell } from './app-shell'
import type { ShellProps } from './shell-props'
import { clearSettingsTabDirty, isSettingsTabDirty, setSettingsTabDirty } from '@/components/settings/dirty-guard'

interface SidebarCallbacks {
  onSelect: (id: string) => void
  onCreate: () => void | Promise<void>
  onOpenBoard: () => void
  onOpenStudio: () => void
  onOpenSettings: () => void
  onCloseSettings: () => void
  onSettingsTabChange: (tab: ShellProps['settingsTab']) => void
}

interface PaletteCallbacks {
  onOpenSettingsTab: (tab: ShellProps['settingsTab']) => void
}

const confirmMocks = vi.hoisted(() => ({ confirm: vi.fn() }))
const sidebarCapture = vi.hoisted(() => ({ props: null as SidebarCallbacks | null }))
const paletteCapture = vi.hoisted(() => ({ props: null as PaletteCallbacks | null }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/hooks/use-confirm', () => ({
  useConfirm: () => ({ confirm: confirmMocks.confirm, confirmDialog: null }),
}))
vi.mock('@/hooks/use-history-level', () => ({
  useBackGesture: vi.fn(),
  useHistoryLevel: vi.fn(),
}))
vi.mock('@/hooks/use-hotkey', () => ({ useHotkey: vi.fn() }))
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }))
vi.mock('@/hooks/use-platform', () => ({ usePlatform: () => 'windows' }))

vi.mock('@keyline-icons/react/two-tone', () => ({
  ArrowLeft: () => null,
  FolderTree: () => null,
  Grid2x2: () => null,
  GripVertical: () => null,
  LayoutColumns: () => null,
  LayoutDashboard: () => null,
  Maximize2: () => null,
  Menu: () => null,
  Minimize2: () => null,
  PanelBottom: () => null,
  PanelRight: () => null,
  Search: () => null,
  X: () => null,
}))
vi.mock('./app-sidebar', () => ({
  AppSidebar: (props: SidebarCallbacks) => {
    sidebarCapture.props = props
    return null
  },
}))
vi.mock('./approval-notifications', () => ({ ApprovalNotifications: () => null }))
vi.mock('./notification-inbox', () => ({ NotificationInbox: () => null }))
vi.mock('./command-palette', () => ({
  CommandPalette: (props: PaletteCallbacks) => {
    paletteCapture.props = props
    return null
  },
}))
vi.mock('./remote-status', () => ({ RemoteStatus: () => null }))
vi.mock('@/components/chat/changes-panel', () => ({ ChangesPanel: () => null }))
vi.mock('@/components/chat/chat-view', () => ({ ChatView: () => null }))
vi.mock('@/components/chat/empty-state', () => ({ EmptyState: () => null }))
vi.mock('@/components/settings', () => ({ default: () => null }))

function renderShell(overrides: Partial<ShellProps> = {}) {
  const props: ShellProps = {
    conversations: [],
    activeId: 'conversation-1',
    projects: [],
    activeProjectId: null,
    page: 'settings',
    settingsTab: 'provider',
    pendingDraft: null,
    headerTitle: 'Settings',
    canDragWindow: true,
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

async function invoke(action: () => unknown) {
  await act(async () => {
    await Promise.resolve(action())
    await Promise.resolve()
  })
}

describe('AppShell settings navigation guard', () => {
  beforeEach(() => {
    confirmMocks.confirm.mockReset()
    sidebarCapture.props = null
    clearSettingsTabDirty('provider')
    clearSettingsTabDirty('general')
  })

  afterEach(() => {
    clearSettingsTabDirty('provider')
    clearSettingsTabDirty('general')
  })

  it.each([
    ['change tab', (props: SidebarCallbacks) => props.onSettingsTabChange('general'), 'onSettingsTabChange'],
    ['close settings', (props: SidebarCallbacks) => props.onCloseSettings(), 'onCloseSettings'],
    ['select a conversation', (props: SidebarCallbacks) => props.onSelect('conversation-2'), 'onSelect'],
    ['create a conversation', (props: SidebarCallbacks) => props.onCreate(), 'onCreate'],
  ] as const)('does not %s when leaving a dirty tab is cancelled', async (_label, action, callback) => {
    setSettingsTabDirty('provider', 'editor', true)
    confirmMocks.confirm.mockResolvedValue(false)
    const props = renderShell()

    await invoke(() => action(sidebarCapture.props!))

    await waitFor(() => expect(confirmMocks.confirm).toHaveBeenCalledTimes(1))
    expect(props[callback]).not.toHaveBeenCalled()
    expect(isSettingsTabDirty('provider')).toBe(true)
  })

  it('clears only the tab being left after confirmation', async () => {
    setSettingsTabDirty('provider', 'provider-editor', true)
    setSettingsTabDirty('general', 'general-editor', true)
    confirmMocks.confirm.mockResolvedValue(true)
    const props = renderShell()

    await invoke(() => sidebarCapture.props!.onSettingsTabChange('general'))

    await waitFor(() => expect(props.onSettingsTabChange).toHaveBeenCalledWith('general'))
    expect(isSettingsTabDirty('provider')).toBe(false)
    expect(isSettingsTabDirty('general')).toBe(true)
  })

  it('keeps the tab dirty when creation fails and asks again on the next leave attempt', async () => {
    setSettingsTabDirty('provider', 'editor', true)
    confirmMocks.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const createError = new Error('create failed')
    const props = renderShell({ onCreate: vi.fn().mockRejectedValue(createError) })

    await invoke(() => sidebarCapture.props!.onCreate())

    await waitFor(() => expect(props.onCreate).toHaveBeenCalledTimes(1))
    expect(isSettingsTabDirty('provider')).toBe(true)
    expect(screen.getByRole('alert')).toHaveTextContent('sidebar.createConversationFailed')

    await invoke(() => sidebarCapture.props!.onCloseSettings())

    await waitFor(() => expect(confirmMocks.confirm).toHaveBeenCalledTimes(2))
    expect(props.onCloseSettings).not.toHaveBeenCalled()
    expect(isSettingsTabDirty('provider')).toBe(true)
  })
})

it('uses the skip link as a focus move without changing the hash', () => {
  window.history.replaceState(null, '', '/#playground/navigation')
  renderShell({ page: 'chat' })
  const skipLink = screen.getByRole('link', { name: 'app.skipToContent' })
  const main = document.getElementById('main-content')
  const click = new MouseEvent('click', { bubbles: true, cancelable: true })

  act(() => {
    skipLink.dispatchEvent(click)
  })

  expect(click.defaultPrevented).toBe(true)
  expect(window.location.hash).toBe('#playground/navigation')
  expect(main).toHaveFocus()
})

it('opens studio, board, settings, and search settings tabs synchronously when no guard is active', () => {
  const props = renderShell({ page: 'chat', settingsTab: 'provider' })

  sidebarCapture.props!.onOpenStudio()
  expect(props.onOpenStudio).toHaveBeenCalledTimes(1)

  sidebarCapture.props!.onOpenBoard()
  expect(props.onOpenBoard).toHaveBeenCalledTimes(1)

  sidebarCapture.props!.onOpenSettings()
  expect(props.onOpenSettings).toHaveBeenCalledTimes(1)

  paletteCapture.props!.onOpenSettingsTab('general')
  expect(props.onSettingsTabChange).toHaveBeenCalledWith('general')
  expect(props.onOpenSettings).toHaveBeenCalledTimes(2)
})
