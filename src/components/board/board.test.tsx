import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/api'
import i18n from '@/i18n'
import TodoBoard from '@/components/chat/todo-board'
import { useBoardStore } from '@/stores/board-store'
import { useConversationStore } from '@/stores/conversation-store'
import type { AcpAgentInfoResponse, BoardTaskInfoResponse, ProjectInfoResponse } from '@/types'
import { AgentCard } from './agent-card'
import { ComposerField } from './card-composer'
import { DraftCard } from './draft-card'
import { FoldedColumn } from './folded-column'
import { Masonry } from './masonry'

beforeEach(async () => {
  await i18n.changeLanguage('en')
  useBoardStore.setState({ composerText: {}, draftProjectId: {} })
  useConversationStore.setState({
    projects: [{ id: 'p-1', name: 'Meridian', source_type: 'local', path: '/tmp/meridian' } as ProjectInfoResponse],
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  useBoardStore.setState({ composerText: {}, draftProjectId: {} })
  useConversationStore.setState({ projects: [] })
})

describe('ComposerField', () => {
  it('submits on Enter and ignores Shift+Enter and IME composition', async () => {
    const onSend = vi.fn()
    render(
      <ComposerField
        value="  hello world  "
        setValue={vi.fn()}
        placeholder="Write..."
        running={false}
        maxLines={4}
        onSend={onSend}
      />,
    )
    const textarea = screen.getByRole('textbox')

    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true })
    expect(onSend).not.toHaveBeenCalled()

    const composingEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    Object.defineProperty(composingEvent, 'isComposing', { value: true })
    textarea.dispatchEvent(composingEvent)
    expect(onSend).not.toHaveBeenCalled()

    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith('hello world')
  })

  it('shows Stop when running with empty input and Send when running with text', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    const onStop = vi.fn()
    const { rerender } = render(
      <ComposerField
        value=""
        setValue={vi.fn()}
        placeholder="Queued..."
        running={true}
        maxLines={4}
        onSend={onSend}
        onStop={onStop}
      />,
    )

    const stopBtn = screen.getByRole('button', { name: i18n.t('board.composer.stop') })
    await user.click(stopBtn)
    expect(onStop).toHaveBeenCalledTimes(1)
    expect(onSend).not.toHaveBeenCalled()

    rerender(
      <ComposerField
        value="follow-up"
        setValue={vi.fn()}
        placeholder="Queued..."
        running={true}
        maxLines={4}
        onSend={onSend}
        onStop={onStop}
      />,
    )

    const sendBtn = screen.getByRole('button', { name: i18n.t('board.composer.send') })
    await user.click(sendBtn)
    expect(onSend).toHaveBeenCalledWith('follow-up')
  })

  it('calls onEscapeEmpty only when input is empty', () => {
    const onEscapeEmpty = vi.fn()
    const { rerender } = render(
      <ComposerField
        value="draft text"
        setValue={vi.fn()}
        placeholder="Task..."
        running={false}
        maxLines={6}
        onSend={vi.fn()}
        onEscapeEmpty={onEscapeEmpty}
      />,
    )
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
    expect(onEscapeEmpty).not.toHaveBeenCalled()

    rerender(
      <ComposerField
        value=""
        setValue={vi.fn()}
        placeholder="Task..."
        running={false}
        maxLines={6}
        onSend={vi.fn()}
        onEscapeEmpty={onEscapeEmpty}
      />,
    )
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
    expect(onEscapeEmpty).toHaveBeenCalledTimes(1)
  })
})

describe('DraftCard', () => {
  it('cancels on Escape when the draft box is empty', async () => {
    const user = userEvent.setup()
    const onDone = vi.fn()
    const { container } = render(<DraftCard stage="backlog" onDone={onDone} onError={vi.fn()} />)
    expect(container.querySelector('[data-draft]')).not.toBeNull()
    expect(screen.getByRole('textbox')).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(onDone).toHaveBeenCalledTimes(1)
  })
})

describe('FoldedColumn', () => {
  it('renders folded attribute and opens on press', async () => {
    const user = userEvent.setup()
    const onOpen = vi.fn()
    const { container } = render(<FoldedColumn title="Review" cards={[]} side="end" onOpen={onOpen} />)
    expect(container.querySelector('[data-folded]')).not.toBeNull()
    await user.click(screen.getByRole('button', { name: i18n.t('board.column.open', { title: 'Review', count: 0 }) }))
    expect(onOpen).toHaveBeenCalledTimes(1)
  })
})

describe('Masonry', () => {
  it('deals items across lanes in index order', () => {
    const { container } = render(
      <Masonry
        items={['a', 'b', 'c']}
        minLaneWidth={304}
        label="Backlog"
        empty="Empty"
        render={(item) => <div key={item}>{item}</div>}
      />,
    )
    expect(container.querySelector('[data-slot="board-masonry"]')).not.toBeNull()
    expect(screen.getByText('a')).toBeInTheDocument()
    expect(screen.getByText('b')).toBeInTheDocument()
    expect(screen.getByText('c')).toBeInTheDocument()
  })
})

describe('TodoBoard', () => {
  it('renders read-only columns, empty states, and status text hooks', () => {
    const { container } = render(
      <TodoBoard
        todos={[
          { content: 'Pending item', active_form: 'Pending', status: 'pending' },
          { content: 'Completed item', active_form: 'Done', status: 'completed' },
        ]}
      />,
    )
    expect(container.querySelector('[data-slot="todo-board-empty"]')).toHaveTextContent(i18n.t('chat.todo.emptyColumn'))
    const texts = [...container.querySelectorAll('[data-slot="todo-board-card-text"]')]
    expect(texts).toHaveLength(2)
    expect(texts[0]).toHaveAttribute('data-status', 'pending')
    expect(texts[0]).toHaveTextContent('Pending item')
    expect(texts[1]).toHaveAttribute('data-status', 'completed')
    expect(texts[1]).toHaveTextContent('Completed item')
  })
})

describe('AgentCard', () => {
  const baseTask: BoardTaskInfoResponse = {
    id: 'task-1',
    project_id: 'p-1',
    conversation_id: 'conv-1',
    source: 'attached',
    title: 'Fix billing edge case',
    request: null,
    stage: 'running',
    position: 0,
    agent_kind: 'acp',
    acp_agent_id: 'codex-custom',
    worktree_path: null,
    created_at: 1,
    updated_at: 2,
    worktree_removed_at: null,
  }

  const codexAgent: AcpAgentInfoResponse = {
    id: 'codex-custom',
    name: 'Codex CLI',
    builtin_kind: null,
    command: 'codex',
    args: ['acp'],
    env: {},
    registry_id: 'codex-acp',
    enabled: true,
    is_default: false,
    sort_order: 2,
    created_at: 0,
    updated_at: 0,
  }

  beforeEach(() => {
    vi.spyOn(api.workspace, 'getGitStatus').mockResolvedValue({
      state: 'ok',
      branch: 'feat/billing-fix',
      dirty: false,
    } as Awaited<ReturnType<typeof api.workspace.getGitStatus>>)
    vi.spyOn(api.assistants, 'list').mockResolvedValue([])
    vi.spyOn(api.providers, 'list').mockResolvedValue([])
    vi.spyOn(api.conversations, 'getSnapshot').mockResolvedValue({
      messages: [],
      turns: [],
    } as unknown as Awaited<ReturnType<typeof api.conversations.getSnapshot>>)
  })

  afterEach(() => {
    useBoardStore.setState({ reviews: [], locks: [] })
  })

  it('hides composer until selected and omits collapse chevron', async () => {
    const props = {
      task: baseTask,
      acpAgent: codexAgent,
      cardAttention: [],
      onSelect: vi.fn(),
      onDeselect: vi.fn(),
      onInspectApproval: vi.fn(),
      onInspectPlanReview: vi.fn(),
      onOpenConversation: vi.fn(),
      onError: vi.fn(),
      confirm: vi.fn().mockResolvedValue(true),
    }

    const { container, rerender } = render(<AgentCard {...props} selected={false} />)
    await waitFor(() => {
      expect(screen.getByText('feat/billing-fix')).toBeInTheDocument()
    })
    expect(container.querySelector('[data-slot="board-composer"]')).toBeNull()
    expect(container.querySelector('.m-board-card__chevron')).toBeNull()
    expect(container.querySelector('[data-slot="board-card"]')).not.toHaveAttribute('data-selected')

    rerender(<AgentCard {...props} selected={true} />)
    await waitFor(() => {
      expect(container.querySelector('[data-slot="board-composer"]')).not.toBeNull()
    })
    expect(container.querySelector('[data-slot="board-card"]')).toHaveAttribute('data-selected')
  })

  it('shows agent icon before title, keeps branch, and omits attached/ACP text badges', async () => {
    const { container } = render(
      <AgentCard
        task={baseTask}
        acpAgent={codexAgent}
        cardAttention={[]}
        selected={false}
        onSelect={vi.fn()}
        onDeselect={vi.fn()}
        onInspectApproval={vi.fn()}
        onInspectPlanReview={vi.fn()}
        onOpenConversation={vi.fn()}
        onError={vi.fn()}
        confirm={vi.fn().mockResolvedValue(true)}
      />,
    )

    const icon = container.querySelector('.m-board-card__agent-icon')
    expect(icon).not.toBeNull()
    expect(icon).toHaveAttribute('title', 'Codex CLI')
    expect(icon?.querySelector('svg')).not.toBeNull()
    expect(screen.queryByText(i18n.t('board.source.attached'))).toBeNull()
    expect(screen.queryByText(i18n.t('board.agent.acp'))).toBeNull()
    await waitFor(() => {
      expect(screen.getByText('feat/billing-fix')).toBeInTheDocument()
    })
  })

  it('shows compact inline approval for short command, hides review buttons while waiting, and submits allow', async () => {
    const user = userEvent.setup()
    const submitSpy = vi.spyOn(api.approvals, 'submitDecision').mockResolvedValue(undefined)
    const approvalItem = {
      kind: 'approval' as const,
      approvalId: 'apr-cmd-1',
      conversationId: 'conv-1',
      toolName: 'run_command',
      arguments: JSON.stringify({ command: 'pnpm build && du -sh dist', description: 'Build and inspect dist size' }),
      askedAt: 100,
    }

    const { container } = render(
      <AgentCard
        task={baseTask}
        acpAgent={codexAgent}
        cardAttention={[approvalItem]}
        selected={false}
        onSelect={vi.fn()}
        onDeselect={vi.fn()}
        onInspectApproval={vi.fn()}
        onInspectPlanReview={vi.fn()}
        onOpenConversation={vi.fn()}
        onError={vi.fn()}
        confirm={vi.fn().mockResolvedValue(true)}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText('feat/billing-fix')).toBeInTheDocument()
    })
    expect(container.querySelector('[data-slot="board-approval"]')).toHaveAttribute('data-kind', 'inline')
    expect(screen.getByText('pnpm build && du -sh dist')).toBeInTheDocument()
    // Non-terminal waiting state must not offer pair/final-gate review actions.
    expect(screen.queryByRole('button', { name: i18n.t('board.review.requestPair') })).toBeNull()
    expect(screen.queryByRole('button', { name: i18n.t('board.review.requestFinalGate') })).toBeNull()

    await user.click(screen.getByRole('button', { name: i18n.t('chat.tool.allow') }))
    expect(submitSpy).toHaveBeenCalledWith({ approval_id: 'apr-cmd-1', decision: { kind: 'approve' } })
  })

  it('shares review sub-agent approval on author tab and routes dialog to review conversation', async () => {
    const user = userEvent.setup()
    const onInspectApproval = vi.fn()
    useBoardStore.setState({
      reviews: [
        {
          id: 'rev-1',
          task_id: 'task-1',
          conversation_id: 'conv-review-1',
          kind: 'final_gate',
          generation: 1,
          status: 'running',
          agent_kind: 'acp',
          acp_agent_id: 'claude_code',
          provider_id: null,
          model_id: null,
          worktree_path: '/tmp/wt',
          mutation_worktree_path: null,
          summary: null,
          created_at: 1,
          updated_at: 2,
        },
      ],
    })
    const reviewDiffItem = {
      kind: 'approval' as const,
      approvalId: 'apr-rev-1',
      conversationId: 'conv-review-1',
      toolName: 'edit_file',
      arguments: JSON.stringify({
        path: 'src/components/board/agent-card.tsx',
        old_string: 'a',
        new_string: 'b',
      }),
      askedAt: 100,
    }

    const { container } = render(
      <AgentCard
        task={baseTask}
        acpAgent={codexAgent}
        cardAttention={[reviewDiffItem]}
        selected={false}
        onSelect={vi.fn()}
        onDeselect={vi.fn()}
        onInspectApproval={onInspectApproval}
        onInspectPlanReview={vi.fn()}
        onOpenConversation={vi.fn()}
        onError={vi.fn()}
        confirm={vi.fn().mockResolvedValue(true)}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText('feat/billing-fix')).toBeInTheDocument()
    })
    expect(container.querySelector('[data-slot="board-approval"]')).toHaveAttribute('data-kind', 'diff')
    await user.click(screen.getByRole('button', { name: i18n.t('board.approval.reviewInDrawer') }))
    // Must pass the review sub-agent's conversation id, never the author's id.
    expect(onInspectApproval).toHaveBeenCalledWith('conv-review-1', 'apr-rev-1')
  })

  it('opens plan review in modal callback instead of leaving the board', async () => {
    const user = userEvent.setup()
    const onInspectPlanReview = vi.fn()
    const planItem = {
      kind: 'plan_review' as const,
      approvalId: 'plan:rev-42',
      reviewId: 'rev-42',
      conversationId: 'conv-1',
      askedAt: 100,
    }

    render(
      <AgentCard
        task={baseTask}
        acpAgent={codexAgent}
        cardAttention={[planItem]}
        selected={false}
        onSelect={vi.fn()}
        onDeselect={vi.fn()}
        onInspectApproval={vi.fn()}
        onInspectPlanReview={onInspectPlanReview}
        onOpenConversation={vi.fn()}
        onError={vi.fn()}
        confirm={vi.fn().mockResolvedValue(true)}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText('feat/billing-fix')).toBeInTheDocument()
    })
    await user.click(screen.getByRole('button', { name: i18n.t('chat.plan.review') }))
    expect(onInspectPlanReview).toHaveBeenCalledWith('rev-42')
  })
})
