import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ContextGauge, hasContextReading } from './context-gauge'
import i18n from '@/i18n'
import type { ContextUsageView } from '@/hooks/use-context-info'

function reading(over: Partial<ContextUsageView> = {}): ContextUsageView {
  return {
    messageCount: 4,
    estimatedTokens: 50_000,
    contextLimit: 200_000,
    autoCompactEnabled: false,
    autoCompactThreshold: 0,
    compactBreaker: 'closed',
    model: 'm1',
    agentKind: null,
    ...over,
  }
}

describe('ContextGauge', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('en')
  })

  it('measures a known window', () => {
    const { container } = render(<ContextGauge context={{ status: 'ready', reading: reading(), retry: () => {} }} />)
    const figures = i18n.t('chat.context.tokens', {
      used: (50_000).toLocaleString(),
      limit: (200_000).toLocaleString(),
    })
    expect(screen.getByRole('button', { name: figures })).toBeInTheDocument()
    const ring = container.querySelector('[role="progressbar"]')
    expect(ring?.parentElement).toHaveAttribute('aria-hidden', 'true')
    expect(ring).toHaveAttribute('aria-label', figures)
    expect(ring).toHaveAttribute('aria-valuenow', '50000')
    expect(ring).toHaveAttribute('aria-valuemax', '200000')
    expect(ring).toHaveClass('ui-progress-circle')
    expect(ring).toHaveAttribute('data-size', 'sm')
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('clamps the ring without hiding an over-capacity reading', () => {
    const { container } = render(
      <ContextGauge
        showPercent
        context={{ status: 'ready', reading: reading({ estimatedTokens: 250_000 }), retry: () => {} }}
      />,
    )
    expect(container.querySelector('[role="progressbar"]')).toHaveAttribute('aria-valuenow', '200000')
    expect(container.querySelector('.ui-progress-circle__fill')).toHaveAttribute('stroke-dashoffset', '0')
    expect(screen.getByText('125%')).toBeInTheDocument()
  })

  it('keeps compaction indeterminate and exposes the action through its trigger', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <ContextGauge compacting context={{ status: 'ready', reading: reading(), retry: () => {} }} />,
    )
    expect(container.querySelector('[role="progressbar"]')).not.toHaveAttribute('aria-valuenow')
    expect(container.querySelector('.ui-progress-circle__svg')).toHaveAttribute('data-indeterminate', 'true')
    await user.click(screen.getByRole('button'))
    expect(await screen.findByText(i18n.t('chat.compact.inProgress'))).toBeInTheDocument()
  })

  /** Nothing is drawn before the first answer: there used to be a 128k
   *  placeholder reading here, which is a window nobody configured. */
  it('draws nothing while the window is being read', () => {
    const { container } = render(<ContextGauge context={{ status: 'loading', retry: () => {} }} />)
    expect(container).toBeEmptyDOMElement()
  })

  /** A window nobody set cannot be read (the backend refuses to size a turn
   *  without one), so it is drawn as that failure, with the backend's reason,
   *  and is not divided into anything. */
  it('says the window could not be read, with the reason', async () => {
    const user = userEvent.setup()
    const reason = "No context window known for 'm1'. Go to Settings → Provider → Model to set one."
    const { container } = render(<ContextGauge context={{ status: 'unavailable', reason, retry: () => {} }} />)

    const trigger = screen.getByRole('button', { name: i18n.t('chat.context.unavailable') })
    expect(container.querySelector('[role="progressbar"]')).toBeNull()
    await user.click(trigger)
    expect(await screen.findByText(reason)).toBeInTheDocument()
  })

  /** A hosted session is measured by the agent; this app's failure to size
   *  its own request is not about that window. */
  it('leaves a hosted session to the agent', () => {
    const { container } = render(
      <ContextGauge
        hosted
        context={{ status: 'unavailable', reason: 'no provider', retry: () => {} }}
        agentUsage={null}
      />,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('renders categorized breakdown, expandable message sub-rows, and cache reuse bar', async () => {
    const user = userEvent.setup()
    render(
      <ContextGauge
        context={{
          status: 'ready',
          reading: reading({
            estimatedTokens: 100_000,
            contextLimit: 200_000,
            breakdown: {
              messages: 80_000,
              messages_detail: { user: 10_000, assistant: 40_000, tool: 25_000, media: 5_000, summary: 0 },
              system_prompt: 5_000,
              system_tools: 10_000,
              sub_agents: 2_000,
              skills: 1_500,
              plugins: 1_000,
              rules: 500,
              free: 100_000,
            },
            lastTurnCache: {
              input_tokens: 100_000,
              cache_read_tokens: 95_000,
              uncached_input_tokens: 5_000,
            },
          }),
          retry: () => {},
        }}
      />,
    )

    await user.click(screen.getByRole('button'))
    expect(await screen.findByText('50.0%')).toBeInTheDocument()
    expect(screen.getByText(i18n.t('chat.context.category.systemTools'))).toBeInTheDocument()
    expect(screen.getByText(i18n.t('chat.context.category.plugins'))).toBeInTheDocument()
    expect(screen.getByText(i18n.t('chat.context.cacheReused'))).toBeInTheDocument()
    expect(screen.getByText('95.0%')).toBeInTheDocument()

    // Expand messages sub-breakdown
    const toggle = screen.getByRole('button', { name: new RegExp(i18n.t('chat.context.category.messages')) })
    expect(screen.queryByText(i18n.t('chat.context.category.messagesMedia'))).toBeNull()
    await user.click(toggle)
    expect(await screen.findByText(i18n.t('chat.context.category.messagesMedia'))).toBeInTheDocument()
    expect(screen.getByText(i18n.t('chat.context.category.messagesTool'))).toBeInTheDocument()
  })
})

describe('ContextGauge in the status tab', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('en')
  })

  it('writes the percentage beside the ring', () => {
    render(<ContextGauge showPercent context={{ status: 'ready', reading: reading(), retry: () => {} }} />)
    expect(screen.getByText('25%')).toBeInTheDocument()
  })

  it('has no percentage where it is not asked for', () => {
    render(<ContextGauge context={{ status: 'ready', reading: reading(), retry: () => {} }} />)
    expect(screen.queryByText('25%')).toBeNull()
  })
})

describe('hasContextReading', () => {
  const ready = (over: Partial<ContextUsageView> = {}) => ({
    status: 'ready' as const,
    reading: reading(over),
    retry: () => {},
  })

  it('agrees with what the gauge draws', () => {
    const cases = [
      { context: ready() },
      { context: ready({ messageCount: 0 }) },
      { context: { status: 'loading' as const, retry: () => {} } },
      { context: { status: 'unavailable' as const, reason: 'x', retry: () => {} } },
      { hosted: true, agentUsage: null, context: { status: 'unavailable' as const, reason: 'x', retry: () => {} } },
      { hosted: true, agentUsage: { used: 10, size: 100 } },
    ]
    for (const props of cases) {
      const { container, unmount } = render(<ContextGauge {...props} />)
      expect(hasContextReading(props), JSON.stringify(props)).toBe(!(container as HTMLElement).matches(':empty'))
      unmount()
    }
  })
})
