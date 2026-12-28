import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { api } from '@/api'
import i18n from '@/i18n'
import type { AcpAgentInfoResponse } from '@/types'
import { AcpSettings } from './acp-settings'

vi.mock('@/api', () => ({
  api: {
    acp: {
      listAgents: vi.fn(),
      createAgent: vi.fn(),
      updateAgent: vi.fn(),
      deleteAgent: vi.fn(),
      testAgent: vi.fn(),
      startAuth: vi.fn(),
      disconnectAuth: vi.fn(),
      startTerminalAuth: vi.fn(),
      sendTerminalInput: vi.fn(),
      setTerminalSize: vi.fn(),
      stopTerminalAuth: vi.fn(),
    },
  },
}))

vi.mock('./dirty-guard', () => ({ useSettingsDirtyRegistration: () => {} }))

const mockApi = vi.mocked(api)

const SEEDED_AGENTS: AcpAgentInfoResponse[] = [
  {
    id: 'claude_code',
    name: 'Claude Code',
    builtin_kind: 'claude_code',
    command: 'docker',
    args: ['run', '-i', 'agent'],
    env: {},
    registry_id: 'claude-acp',
    enabled: true,
    is_default: true,
    sort_order: 0,
    created_at: 0,
    updated_at: 0,
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    builtin_kind: 'antigravity',
    command: 'agy',
    args: ['acp', '--process-per-session'],
    env: {},
    registry_id: null,
    enabled: true,
    is_default: false,
    sort_order: 1,
    created_at: 0,
    updated_at: 0,
  },
]

describe('AcpSettings', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('en')
  })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  // ACP agent commands are binaries this app executes. A failed read must show
  // an error instead of a defaults form a Save would write back over the user's
  // configured command.
  it('shows an error instead of a defaults form a Save would write back', async () => {
    mockApi.acp.listAgents.mockRejectedValueOnce('db locked')
    mockApi.acp.listAgents.mockResolvedValue(SEEDED_AGENTS)
    const user = userEvent.setup()
    render(<AcpSettings />)

    expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('settings.acp.loadError'))
    expect(screen.queryByRole('button', { name: i18n.t('common.save') })).not.toBeInTheDocument()
    expect(mockApi.acp.updateAgent).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: i18n.t('common.retry') }))
    expect(await screen.findByRole('button', { name: i18n.t('common.save') })).toBeInTheDocument()
    expect(screen.getByDisplayValue('docker')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Antigravity/ })).toBeInTheDocument()
  })

  it('switches to Antigravity and renders probed ACP v1 capabilities', async () => {
    mockApi.acp.listAgents.mockResolvedValue(SEEDED_AGENTS)
    mockApi.acp.testAgent.mockResolvedValue({
      ok: true,
      agent: 'Antigravity 1.5.22',
      protocol_version: 1,
      load_session: true,
      resume_session: true,
      list_sessions: true,
      close_session: true,
      http_mcp: true,
      supports_logout: true,
      supports_terminal_auth: true,
      supports_auto_review: true,
      auth_methods: [
        {
          id: 'terminal-login',
          name: 'Log in with Google',
          description: null,
          method_type: 'terminal',
          args: ['--login'],
          env: {},
          sensitive_env_keys: [],
        },
      ],
      error: null,
    })

    const user = userEvent.setup()
    render(<AcpSettings />)

    await screen.findByDisplayValue('docker')
    await user.click(screen.getByRole('button', { name: /Antigravity/ }))
    expect(screen.getByDisplayValue('agy')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: i18n.t('settings.acp.check') }))
    expect(await screen.findByText(/Antigravity 1.5.22/)).toBeInTheDocument()
    expect(screen.getByText('MCP HTTP')).toBeInTheDocument()
    expect(screen.getByText('Terminal Auth')).toBeInTheDocument()
    expect(screen.getByText('Auto Review')).toBeInTheDocument()
  })
})
