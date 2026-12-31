import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/api'
import { buildTurns } from '@/lib/turns'
import { useConversationStore } from '@/stores/conversation-store'
import {
  APPROVAL_HOTKEY_DELAY_MS,
  targetApproval,
  targetApprovalTurnId,
  useTranscriptHotkeys,
} from './use-transcript-hotkeys'
import type { ContentBlock, MessageViewModel, ToolCallDisplay } from '@/types'

vi.mock('@/api', () => ({
  api: {
    approvals: {
      submitDecision: vi.fn().mockResolvedValue(undefined),
    },
  },
}))

let seq = 0

function msg(role: MessageViewModel['role'], over: Partial<MessageViewModel> = {}): MessageViewModel {
  seq += 1
  return {
    id: `m${seq}`,
    conversation_id: 'c',
    role,
    content: '',
    provider_id: null,
    model_id: null,
    input_tokens: null,
    output_tokens: null,
    tool_calls: null,
    tool_call_id: null,
    sort_order: seq,
    created_at: 0,
    reasoning_content: null,
    rating: null,
    is_compact_summary: false,
    sender_id: null,
    parent_id: null,
    compact_anchor_id: null,
    source: null,
    turn_id: null,
    tool_outcome: null,
    auto_review: null,
    tool_diffs: null,
    context_items: [],
    tool_media: [],
    ttft_ms: null,
    generation_ms: null,
    ...over,
  }
}

function tool(name: string, status: ToolCallDisplay['status'], over: Partial<ToolCallDisplay> = {}): ContentBlock {
  seq += 1
  return {
    type: 'tool_call',
    data: {
      call_id: `${name}-${seq}`,
      tool_name: name,
      arguments: '{}',
      status,
      ...(status === 'pending' ? { approval_id: `appr-${seq}` } : {}),
      ...over,
    },
  }
}

const text = (t: string): ContentBlock => ({ type: 'text', text: t })

describe('targetApproval', () => {
  it('answers the unanswered call of the turn being worked on', () => {
    const pending = tool('run_command', 'pending')
    const turns = buildTurns([
      msg('user', { content: 'q' }),
      msg('assistant', { _blocks: [text('need this'), pending] }),
    ])
    expect(targetApproval(turns)).toEqual({ approvalId: pending.type === 'tool_call' ? pending.data.approval_id : '' })
  })

  /// The user typed something after the question was asked. That is the
  /// boundary: whatever they press now is about the newer turn.
  it('does not reach back past a later turn that has an answer', () => {
    const turns = buildTurns([
      msg('user', { content: 'one' }),
      msg('assistant', { _blocks: [tool('run_command', 'pending')] }),
      msg('user', { content: 'two' }),
      msg('assistant', { _blocks: [text('sure')] }),
    ])
    expect(targetApproval(turns)).toBeNull()
  })

  /// A queued prompt is a turn with nothing in it yet, and stepping over it is
  /// what keeps the shortcut working while something is queued.
  it('steps over a trailing turn that has no answer yet', () => {
    const pending = tool('run_command', 'pending')
    const turns = buildTurns([
      msg('user', { content: 'one' }),
      msg('assistant', { _blocks: [pending] }),
      msg('user', { content: 'queued' }),
    ])
    expect(targetApproval(turns)).toEqual({ approvalId: pending.type === 'tool_call' ? pending.data.approval_id : '' })
  })

  it('answers a delegated run through the question it raised', () => {
    const nested = { approval_id: 'nested-1', call_id: 'inner', tool_name: 'run_command', arguments: '{}' }
    const turns = buildTurns([
      msg('user', { content: 'q' }),
      msg('assistant', { _blocks: [tool('run_agent', 'running', { nested_approval: nested })] }),
    ])
    expect(targetApproval(turns)).toEqual({ approvalId: 'nested-1' })
  })

  it('excludes ask_user forms from Allow/Deny hotkeys while still locating their turn for the inbox', () => {
    const turns = buildTurns([
      msg('user', { content: 'q' }),
      msg('assistant', { _blocks: [tool('ask_user', 'pending')] }),
    ])
    expect(targetApproval(turns)).toBeNull()
    expect(targetApprovalTurnId(turns)).toBe(turns[0].id)
  })

  it('finds nothing when nothing is waiting', () => {
    const turns = buildTurns([
      msg('user', { content: 'q' }),
      msg('assistant', { _blocks: [tool('read_file', 'completed')] }),
    ])
    expect(targetApproval(turns)).toBeNull()
    expect(targetApprovalTurnId(turns)).toBeNull()
  })

  /** What the inbox's "go to the card" scrolls to: the turn holding the very
   *  question the shortcuts would answer, not merely the last turn. */
  it('names the turn that holds the question', () => {
    const turns = buildTurns([
      msg('user', { content: 'one' }),
      msg('assistant', { _blocks: [tool('run_command', 'pending')] }),
      msg('user', { content: 'queued' }),
    ])
    expect(targetApprovalTurnId(turns)).toBe(turns[0].id)
  })
})

function Harness({ turns }: { turns: ReturnType<typeof buildTurns> }) {
  useTranscriptHotkeys(turns)
  return <div data-slot="message-scroller-viewport" />
}

describe('useTranscriptHotkeys', () => {
  let now = 10_000

  beforeEach(() => {
    now = 10_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    vi.mocked(api.approvals.submitDecision).mockClear()
    useConversationStore.setState({ sessions: {}, activeId: 'conv', denyRequestApprovalId: null })
    useConversationStore.getState().ensureSession('conv')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('ignores Enter during the initial cooldown, then approves once armed', async () => {
    const pending = tool('run_command', 'pending')
    const turns = buildTurns([msg('user', { content: 'q' }), msg('assistant', { _blocks: [pending] })])
    render(<Harness turns={turns} />)

    // In-flight Enter right after the approval appears must be ignored.
    now += APPROVAL_HOTKEY_DELAY_MS - 50
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Enter' })
    })
    expect(api.approvals.submitDecision).not.toHaveBeenCalled()

    // Once the cooldown elapses, Enter approves cleanly.
    now += 100
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Enter' })
    })
    expect(api.approvals.submitDecision).toHaveBeenCalledWith({
      approval_id: pending.type === 'tool_call' ? pending.data.approval_id : '',
      decision: { kind: 'approve' },
    })
  })

  it('re-arms the cooldown when a second approval arrives so double-Enter cannot approve both', async () => {
    const first = tool('run_command', 'pending')
    const second = tool('run_command', 'pending')
    const { rerender } = render(
      <Harness turns={buildTurns([msg('user', { content: 'q' }), msg('assistant', { _blocks: [first] })])} />,
    )
    now += APPROVAL_HOTKEY_DELAY_MS + 10
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Enter' })
    })
    expect(api.approvals.submitDecision).toHaveBeenCalledTimes(1)

    rerender(<Harness turns={buildTurns([msg('user', { content: 'q' }), msg('assistant', { _blocks: [second] })])} />)
    now += 50
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Enter' })
    })
    expect(api.approvals.submitDecision).toHaveBeenCalledTimes(1)
  })

  it('ignores Enter right after typing in a text field even if the field just disabled', async () => {
    const pending = tool('run_command', 'pending')
    const idleTurns = buildTurns([msg('user', { content: 'q' })])
    const pendingTurns = buildTurns([msg('user', { content: 'q' }), msg('assistant', { _blocks: [pending] })])
    const { container, rerender } = render(
      <>
        <textarea aria-label="composer" />
        <Harness turns={idleTurns} />
      </>,
    )

    // User types in the composer right before the approval pops up.
    await act(async () => {
      fireEvent.keyDown(container.querySelector('textarea')!, { key: 'a' })
    })
    rerender(
      <>
        <textarea aria-label="composer" disabled />
        <Harness turns={pendingTurns} />
      </>,
    )
    now += APPROVAL_HOTKEY_DELAY_MS - 10
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Enter' })
    })
    expect(api.approvals.submitDecision).not.toHaveBeenCalled()
  })

  it('asks the owning panel to take a refusal on Escape', async () => {
    const pending = tool('run_command', 'pending')
    const turns = buildTurns([msg('user', { content: 'q' }), msg('assistant', { _blocks: [pending] })])
    render(<Harness turns={turns} />)
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Escape' })
    })
    expect(useConversationStore.getState().denyRequestApprovalId).toBe(
      pending.type === 'tool_call' ? pending.data.approval_id : '',
    )
  })

  it('does not hijack Enter or Escape when focus is inside a text input, button, or open dialog', async () => {
    const pending = tool('run_command', 'pending')
    const turns = buildTurns([msg('user', { content: 'q' }), msg('assistant', { _blocks: [pending] })])
    const { container } = render(
      <>
        <input aria-label="reason" />
        <button type="button">Deny</button>
        <Harness turns={turns} />
      </>,
    )
    now += APPROVAL_HOTKEY_DELAY_MS + 10

    await act(async () => {
      fireEvent.keyDown(container.querySelector('input')!, { key: 'Enter' })
      fireEvent.keyDown(container.querySelector('input')!, { key: 'Escape' })
      fireEvent.keyDown(container.querySelector('button')!, { key: 'Enter' })
    })
    expect(api.approvals.submitDecision).not.toHaveBeenCalled()
    expect(useConversationStore.getState().denyRequestApprovalId).toBeNull()

    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.appendChild(dialog)
    try {
      await act(async () => {
        fireEvent.keyDown(document.body, { key: 'Enter' })
        fireEvent.keyDown(document.body, { key: 'Escape' })
      })
      expect(api.approvals.submitDecision).not.toHaveBeenCalled()
      expect(useConversationStore.getState().denyRequestApprovalId).toBeNull()
    } finally {
      dialog.remove()
    }
  })

  it('does nothing when the transcript is behind another page', async () => {
    const pending = tool('run_command', 'pending')
    const turns = buildTurns([msg('user', { content: 'q' }), msg('assistant', { _blocks: [pending] })])
    render(
      <div inert>
        <Harness turns={turns} />
      </div>,
    )
    now += APPROVAL_HOTKEY_DELAY_MS + 10
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Enter' })
    })
    expect(api.approvals.submitDecision).not.toHaveBeenCalled()
  })

  it('only responds on the focused split pane when multiple transcripts are mounted', async () => {
    const unfocusedPending = tool('run_command', 'pending')
    const focusedPending = tool('run_command', 'pending')
    const unfocusedTurns = buildTurns([
      msg('user', { content: 'q1' }),
      msg('assistant', { _blocks: [unfocusedPending] }),
    ])
    const focusedTurns = buildTurns([msg('user', { content: 'q2' }), msg('assistant', { _blocks: [focusedPending] })])

    function SplitHarness({ turns, enabled }: { turns: Turn[]; enabled: boolean }) {
      useTranscriptHotkeys(turns, enabled)
      return <div data-slot="message-scroller-viewport" />
    }

    render(
      <>
        <SplitHarness turns={unfocusedTurns} enabled={false} />
        <SplitHarness turns={focusedTurns} enabled={true} />
      </>,
    )
    now += APPROVAL_HOTKEY_DELAY_MS + 10
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Enter' })
    })
    expect(api.approvals.submitDecision).toHaveBeenCalledTimes(1)
    expect(api.approvals.submitDecision).toHaveBeenCalledWith({
      approval_id: focusedPending.type === 'tool_call' ? focusedPending.data.approval_id : '',
      decision: { kind: 'approve' },
    })
  })
})
