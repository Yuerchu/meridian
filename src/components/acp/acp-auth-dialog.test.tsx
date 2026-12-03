import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { api } from '@/api'
import i18n from '@/i18n'
import { AcpAuthDialog } from './acp-auth-dialog'

vi.mock('@/api', () => ({
  api: {
    acp: {
      startAuth: vi.fn(),
      disconnectAuth: vi.fn(),
      startTerminalAuth: vi.fn(),
      sendTerminalInput: vi.fn(),
      setTerminalSize: vi.fn(),
      stopTerminalAuth: vi.fn(),
    },
  },
}))

vi.mock('@/lib/transport', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}))

const mockApi = vi.mocked(api)

describe('AcpAuthDialog', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('en')
  })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('invokes startAuth for protocol agent methods and disconnectAuth for logout', async () => {
    mockApi.acp.startAuth.mockResolvedValue(undefined)
    mockApi.acp.disconnectAuth.mockResolvedValue(undefined)
    const onAuthenticated = vi.fn()
    const onOpenChange = vi.fn()
    const user = userEvent.setup()

    render(
      <AcpAuthDialog
        isOpen
        onOpenChange={onOpenChange}
        agentId="antigravity"
        agentName="Antigravity"
        command="agy"
        args={['acp', '--process-per-session']}
        methods={[
          {
            id: 'oauth-personal',
            name: 'Google Account',
            description: 'Sign in with Google',
            method_type: 'agent',
            args: [],
            env: {},
            sensitive_env_keys: [],
          },
        ]}
        supportsLogout
        onAuthenticated={onAuthenticated}
      />,
    )

    await user.click(screen.getByRole('button', { name: i18n.t('acp.auth.logout') }))
    expect(mockApi.acp.disconnectAuth).toHaveBeenCalledWith({ agent_id: 'antigravity' })

    await user.click(screen.getByRole('button', { name: i18n.t('acp.auth.signIn') }))
    expect(mockApi.acp.startAuth).toHaveBeenCalledWith({
      agent_id: 'antigravity',
      method_id: 'oauth-personal',
    })
    expect(onAuthenticated).toHaveBeenCalledTimes(1)
  })

  it('gates terminal auth launch behind explicit confirmation when sensitive env keys are present', async () => {
    const user = userEvent.setup()

    render(
      <AcpAuthDialog
        isOpen
        onOpenChange={() => {}}
        agentId="antigravity"
        agentName="Antigravity"
        command="agy"
        args={['acp', '--process-per-session']}
        methods={[
          {
            id: 'terminal-login',
            name: 'Terminal Login',
            description: null,
            method_type: 'terminal',
            args: ['--login'],
            env: { HTTPS_PROXY: 'http://127.0.0.1:8080' },
            sensitive_env_keys: ['HTTPS_PROXY'],
          },
        ]}
        supportsLogout={false}
      />,
    )

    await user.click(screen.getByRole('button', { name: i18n.t('acp.auth.signIn') }))
    expect(screen.getByText(/agy acp --process-per-session --login/)).toBeInTheDocument()

    const launchBtn = screen.getByRole('button', { name: i18n.t('acp.auth.launchTerminal') })
    expect(launchBtn).toBeDisabled()

    await user.click(screen.getByRole('checkbox'))
    expect(launchBtn).toBeEnabled()
  })
})
