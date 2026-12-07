import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'

import { AppShell } from './app-shell'
import type { ShellProps } from './shell-props'
import { SettingsPage } from '@/components/settings/settings-page'
import { SettingsStack, useSettingsDraft, useSettingsStack } from '@/components/settings/settings-stack'
import { clearSettingsTabDirty } from '@/components/settings/dirty-guard'

type Level = { kind: 'provider'; name: string } | { kind: 'model'; name: string }

function DemoSettingsStack() {
  const stack = useSettingsStack<Level>()
  const [providerName, setProviderName] = useState('Deepseek')
  const [dirtyModel, setDirtyModel] = useState(false)

  return (
    <div data-slot="settings-scroller">
      <SettingsStack stack={stack}>
        {(level) => {
          if (level === null) {
            return (
              <SettingsPage title="Providers">
                <button type="button" onClick={() => stack.push({ kind: 'provider', name: providerName })}>
                  Open provider
                </button>
              </SettingsPage>
            )
          }
          if (level.kind === 'provider') {
            return (
              <SettingsPage title={providerName}>
                <button type="button" onClick={() => setProviderName('DeepSeek Pro')}>
                  Rename provider
                </button>
                <button type="button" onClick={() => stack.push({ kind: 'model', name: 'deepseek-chat' })}>
                  Open model
                </button>
              </SettingsPage>
            )
          }
          return <ModelLeaf name={level.name} dirty={dirtyModel} onMarkDirty={() => setDirtyModel(true)} />
        }}
      </SettingsStack>
    </div>
  )
}

function ModelLeaf({ name, dirty, onMarkDirty }: { name: string; dirty: boolean; onMarkDirty: () => void }) {
  useSettingsDraft('provider', 'model-leaf', dirty)
  return (
    <SettingsPage title={name}>
      <button type="button" onClick={onMarkDirty}>
        Edit model
      </button>
    </SettingsPage>
  )
}

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/hooks/use-history-level', () => ({
  useBackGesture: vi.fn(),
  useHistoryLevel: vi.fn(),
}))
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }))
vi.mock('@/hooks/use-platform', () => ({ usePlatform: () => 'windows' }))
vi.mock('./app-sidebar', () => ({ AppSidebar: () => null }))
vi.mock('./approval-notifications', () => ({ ApprovalNotifications: () => null }))
vi.mock('./notification-inbox', () => ({ NotificationInbox: () => null }))
vi.mock('./command-palette', () => ({ CommandPalette: () => null }))
vi.mock('./remote-status', () => ({ RemoteStatus: () => null }))
vi.mock('@/components/chat/changes-panel', () => ({ ChangesPanel: () => null }))
vi.mock('@/components/chat/chat-view', () => ({ ChatView: () => null }))
vi.mock('@/components/chat/empty-state', () => ({ EmptyState: () => null }))
vi.mock('@/components/settings', () => ({ default: () => <DemoSettingsStack /> }))

function renderShell() {
  const props: ShellProps = {
    conversations: [],
    activeId: null,
    projects: [],
    activeProjectId: null,
    page: 'settings',
    settingsTab: 'provider',
    pendingDraft: null,
    headerTitle: 'Providers',
    canDragWindow: true,
    onSelect: vi.fn(),
    onCreate: vi.fn().mockResolvedValue(undefined),
    onDelete: vi.fn().mockResolvedValue(undefined),
    onRename: vi.fn().mockResolvedValue(undefined),
    onTogglePin: vi.fn().mockResolvedValue(undefined),
    onToggleArchive: vi.fn().mockResolvedValue(undefined),
    onMoveToProject: vi.fn().mockResolvedValue(null),
    onSelectProject: vi.fn(),
    onCreateProject: vi.fn().mockResolvedValue(undefined),
    onCreateHostedSession: vi.fn().mockResolvedValue(null),
    onDeleteProject: vi.fn().mockResolvedValue(undefined),
    onRenameProject: vi.fn().mockResolvedValue(undefined),
    onOpenSettings: vi.fn(),
    onCloseSettings: vi.fn(),
    onOpenBoard: vi.fn(),
    onCloseBoard: vi.fn(),
    onOpenStudio: vi.fn(),
    onCloseStudio: vi.fn(),
    onSettingsTabChange: vi.fn(),
    onCreateWithDraft: vi.fn().mockResolvedValue(undefined),
    onInitialDraftConsumed: vi.fn(),
  }
  return render(<AppShell {...props} />)
}

describe('AppShell header trail with SettingsStack', () => {
  beforeEach(() => {
    clearSettingsTabDirty('provider')
  })

  afterEach(() => {
    clearSettingsTabDirty('provider')
  })

  it('replaces the drawer toggle and heading with ← + PathBar on sub-pages and omits the in-page back row', async () => {
    const user = userEvent.setup()
    renderShell()

    // Level 0: heading + drawer toggle, no back button or PathBar.
    expect(await screen.findByRole('button', { name: 'Open provider' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Providers' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'sidebar.toggle' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'common.back' })).not.toBeInTheDocument()

    // Level 1: header swaps to ← + PathBar; in-page back bar is absent.
    await user.click(screen.getByRole('button', { name: 'Open provider' }))
    expect(screen.getByRole('heading', { level: 2, name: 'Deepseek' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'sidebar.toggle' })).not.toBeInTheDocument()
    const backButton = screen.getByRole('button', { name: 'common.back' })
    expect(backButton).toHaveAttribute('data-slot', 'app-header-back')
    // Must mount as a fresh button rather than reusing the hidden drawer toggle
    // (otherwise Button's popLayout icon-swap animates ArrowLeft out of Menu).
    expect(backButton.querySelectorAll('.ui-button__icon-swap')).toHaveLength(1)
    expect(backButton.querySelector('.ui-button__icon-swap')).not.toHaveAttribute('style')
    expect(document.querySelector('[data-slot="settings-page-bar"]')).toBeNull()
    expect(screen.getByRole('button', { name: 'Providers' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Deepseek' })).toHaveAttribute('aria-current', 'location')
    expect(document.querySelector('[data-slot="app-trail-current"]')).toHaveTextContent('Deepseek')

    // Renaming updates the PathBar segment live.
    await user.click(screen.getByRole('button', { name: 'Rename provider' }))
    expect(screen.getByRole('button', { name: 'DeepSeek Pro' })).toHaveAttribute('aria-current', 'location')

    // Level 2: three segments in PathBar; ← pops one level, clicking root jumps all the way back.
    await user.click(screen.getByRole('button', { name: 'Open model' }))
    expect(screen.getByRole('button', { name: 'deepseek-chat' })).toHaveAttribute('aria-current', 'location')
    expect(screen.getByRole('button', { name: 'DeepSeek Pro' })).not.toHaveAttribute('aria-current')

    await user.click(screen.getByRole('button', { name: 'common.back' }))
    expect(screen.getByRole('heading', { level: 2, name: 'DeepSeek Pro' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Open model' }))
    await user.click(screen.getByRole('button', { name: 'Providers' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Providers' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'sidebar.toggle' })).toBeInTheDocument()
  })

  it('asks before discarding a dirty draft when jumping back via PathBar', async () => {
    const user = userEvent.setup()
    renderShell()

    await user.click(await screen.findByRole('button', { name: 'Open provider' }))
    await user.click(screen.getByRole('button', { name: 'Open model' }))
    await user.click(screen.getByRole('button', { name: 'Edit model' }))

    await user.click(screen.getByRole('button', { name: 'Providers' }))
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('heading', { level: 2, name: 'deepseek-chat' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Providers' }))
    await user.click(await screen.findByRole('button', { name: 'common.discardChanges' }))
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Providers' })).toBeInTheDocument())
  })
})
