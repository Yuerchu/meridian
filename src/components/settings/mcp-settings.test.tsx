import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { api } from '@/api'
import i18n from '@/i18n'
import { resizeViewportTo } from '@/test/viewport'
import type { McpServerInfoResponse, McpServerToolInfoResponse } from '@/types'
import { McpSettings } from './mcp-settings'

vi.mock('@/api', () => ({
  api: {
    preferences: {
      get: vi.fn(),
      set: vi.fn(),
    },
    mcp: {
      listServers: vi.fn(),
      listServerTools: vi.fn(),
      listConnectionStatuses: vi.fn(),
      createServer: vi.fn(),
      deleteServer: vi.fn(),
      updateServer: vi.fn(),
      connectServer: vi.fn(),
      setToolEnabled: vi.fn(),
      getDefaultPolicy: vi.fn(),
      setDefaultPolicy: vi.fn(),
      setServerPolicy: vi.fn(),
      setToolPolicy: vi.fn(),
      approveAlwaysTools: vi.fn(),
      disconnectServer: vi.fn(),
    },
    conversations: {
      getPrefixBoundThinkingImpact: vi.fn(),
      resetPrefixBoundThinking: vi.fn(),
    },
  },
}))

const mockApi = vi.mocked(api)

function makeServer(id: string, name: string, transportType: string): McpServerInfoResponse {
  return {
    id,
    name,
    transport_type: transportType,
    command: transportType === 'stdio' ? 'npx' : null,
    args: transportType === 'stdio' ? [] : null,
    env: transportType === 'stdio' ? {} : null,
    url: transportType === 'streamablehttp' ? 'https://example.com/mcp' : null,
    headers: transportType === 'streamablehttp' ? { Authorization: 'Bearer secret-token' } : null,
    is_enabled: false,
    default_policy: null,
    tool_policies: null,
    approved_always_tools: null,
    sort_order: 0,
    created_at: 0,
    updated_at: 0,
  } as McpServerInfoResponse
}

describe('McpSettings pages', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('en')
  })

  beforeEach(() => {
    vi.clearAllMocks()
    resizeViewportTo(1024)
    mockApi.preferences.get.mockResolvedValue({
      key: 'tools.anthropic_search_strategy',
      value: 'server_bm25',
    } as never)
    mockApi.preferences.set.mockResolvedValue(undefined as never)
    mockApi.mcp.listServers.mockResolvedValue([
      makeServer('stdio-server', 'Local tools', 'stdio'),
      makeServer('http-server', 'Remote tools', 'streamablehttp'),
    ])
    mockApi.mcp.listServerTools.mockResolvedValue([])
    mockApi.mcp.listConnectionStatuses.mockResolvedValue([])
    mockApi.mcp.getDefaultPolicy.mockResolvedValue({
      scope: 'local_only',
      loading: 'deferred',
      approval: 'request_approve',
    })
    mockApi.mcp.setDefaultPolicy.mockImplementation(async (req) => req)
    mockApi.mcp.updateServer.mockResolvedValue(undefined as never)
    mockApi.mcp.deleteServer.mockResolvedValue(undefined as never)
    mockApi.mcp.setToolEnabled.mockResolvedValue(undefined as never)
    mockApi.conversations.getPrefixBoundThinkingImpact.mockResolvedValue({ affected_conversations: 0 })
    mockApi.conversations.resetPrefixBoundThinking.mockResolvedValue({ cleared_messages: 0 })
  })

  it('lists servers as rows of one card, name and transport on one line', async () => {
    const { container } = render(<McpSettings />)

    const local = await screen.findByRole('button', { name: 'Local tools' })
    const remote = screen.getByRole('button', { name: 'Remote tools' })
    expect(local).toHaveAttribute('data-key', 'stdio-server')
    // The transport is a tag describing the row, not part of its name.
    expect(remote).toHaveAccessibleDescription(/HTTP/)
    const list = container.querySelector<HTMLElement>('[data-slot="mcp-server-list"]')!
    const card = list.querySelector<HTMLElement>('.ui-settings-group__rows')!
    expect(card.lastElementChild).toHaveAttribute('data-slot', 'settings-add-row')
    expect(within(list).getByRole('button', { name: i18n.t('settings.mcp.addServer') })).toBeInTheDocument()
  })

  it('opens a server as a page over the list, and Back returns to it', async () => {
    const user = userEvent.setup()
    render(<McpSettings />)

    await user.click(await screen.findByRole('button', { name: 'Remote tools' }))
    expect(await screen.findByRole('heading', { name: 'Remote tools' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: i18n.t('settings.mcp.delete') })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: i18n.t('common.back') }))
    expect(await screen.findByRole('button', { name: 'Local tools' })).toBeInTheDocument()
  })

  it('masks header values until they are shown, and saves them as a map', async () => {
    const user = userEvent.setup()
    render(<McpSettings />)
    await user.click(await screen.findByRole('button', { name: 'Remote tools' }))

    const value = await screen.findByRole('textbox', { name: 'Name 1' })
    expect(value).toHaveValue('Authorization')
    const secret = screen.getByLabelText('Value 1')
    expect(secret).toHaveAttribute('type', 'password')
    expect(secret).toHaveValue('Bearer secret-token')

    await user.click(screen.getByRole('button', { name: i18n.t('settings.mcp.kv.addHeader') }))
    const firstRow = secret.closest<HTMLElement>('[data-slot="mcp-kv-row"]')!
    await user.click(within(firstRow).getByRole('button', { name: 'Show password' }))
    expect(screen.getByLabelText('Value 1')).toHaveAttribute('type', 'text')
    expect(screen.getByLabelText('Value 2')).toHaveAttribute('type', 'password')

    await user.type(screen.getByRole('textbox', { name: 'Name 2' }), 'X-Trace')
    await user.type(screen.getByLabelText('Value 2'), 'on')
    await user.click(screen.getByRole('button', { name: i18n.t('common.save') }))

    await waitFor(() =>
      expect(mockApi.mcp.updateServer).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'http-server',
          headers: { Authorization: 'Bearer secret-token', 'X-Trace': 'on' },
        }),
      ),
    )
  })

  it('refuses a header name given twice instead of letting the last one win', async () => {
    const user = userEvent.setup()
    render(<McpSettings />)
    await user.click(await screen.findByRole('button', { name: 'Remote tools' }))

    await user.click(await screen.findByRole('button', { name: i18n.t('settings.mcp.kv.addHeader') }))
    await user.type(screen.getByRole('textbox', { name: 'Name 2' }), 'Authorization')
    await user.type(screen.getByLabelText('Value 2'), 'other')
    await user.click(screen.getByRole('button', { name: i18n.t('common.save') }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Authorization')
    expect(mockApi.mcp.updateServer).not.toHaveBeenCalled()
  })

  it('deletes from a danger row after confirming, and unwinds to the list', async () => {
    const user = userEvent.setup()
    render(<McpSettings />)
    await user.click(await screen.findByRole('button', { name: 'Local tools' }))

    mockApi.mcp.listServers.mockResolvedValue([makeServer('http-server', 'Remote tools', 'streamablehttp')])
    await user.click(await screen.findByRole('button', { name: i18n.t('settings.mcp.delete') }))
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: i18n.t('common.delete') }),
    )

    await waitFor(() => expect(mockApi.mcp.deleteServer).toHaveBeenCalledWith({ id: 'stdio-server' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Local tools' })).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'Remote tools' })).toBeInTheDocument()
  })

  it('draws a context meter and per-server share when tools are connected', async () => {
    mockApi.mcp.listConnectionStatuses.mockResolvedValue([
      { server_id: 'stdio-server', state: 'connected', tool_count: 2 },
    ])
    mockApi.mcp.listServerTools.mockResolvedValue([
      makeTool('stdio-server', 'Local tools', 'read', true, 400),
      makeTool('stdio-server', 'Local tools', 'write', false, 600),
    ])
    const { container } = render(<McpSettings />)

    await waitFor(() => {
      expect(container.querySelector('[data-slot="mcp-context-meter"]')).toBeTruthy()
    })
    expect(container.querySelector('[data-slot="mcp-context-meter"]')).toHaveTextContent('1 tool')
    expect(screen.getByRole('button', { name: 'Local tools' })).toHaveAccessibleDescription(/1\/2/)
  })

  it('toggles a tool immediately and rolls back when the write fails', async () => {
    const user = userEvent.setup()
    mockApi.mcp.listConnectionStatuses.mockResolvedValue([
      { server_id: 'stdio-server', state: 'connected', tool_count: 1 },
    ])
    mockApi.mcp.listServerTools.mockResolvedValue([makeTool('stdio-server', 'Local tools', 'read', true, 400)])
    mockApi.mcp.setToolEnabled.mockRejectedValueOnce('disk full')
    render(<McpSettings />)

    await user.click(await screen.findByRole('button', { name: 'Local tools' }))
    const toggle = await screen.findByRole('switch', { name: 'read' })
    expect(toggle).toBeChecked()
    await user.click(toggle)

    expect(await screen.findByRole('alert')).toHaveTextContent('disk full')
    expect(toggle).toBeChecked()
    expect(mockApi.mcp.setToolEnabled).toHaveBeenCalledWith({
      server_id: 'stdio-server',
      tool_name: 'read',
      enabled: false,
    })
  })
})

function makeTool(
  serverId: string,
  serverName: string,
  name: string,
  enabled: boolean,
  tokens: number,
): McpServerToolInfoResponse {
  return {
    server_id: serverId,
    server_name: serverName,
    qualified_name: `mcp__${serverName}__${name}`,
    name,
    description: `${name} a path`,
    input_schema: { type: 'object' },
    enabled,
    definition_tokens: tokens,
    resolved_policy: {
      scope: 'local_only',
      loading: 'deferred',
      approval: 'request_approve',
      needs_always_reapproval: false,
    },
  }
}
