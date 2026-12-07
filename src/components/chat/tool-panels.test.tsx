import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { ToolCallBlock } from './tool-call-block'
import {
  ChatTool,
  ChatToolApproval,
  ChatToolContent,
  ChatToolPanelBody,
  ChatToolPresentationProvider,
  ChatToolTrigger,
} from '@/components/yuerchu-ui/components/chat-tool/chat-tool'
import { resetEditLocations } from '@/hooks/use-edit-location'
import i18n from '@/i18n'
import { api } from '@/api'
import { TOOLS, type BlockKind } from '@/lib/tool-catalog'
import { useConversationStore } from '@/stores/conversation-store'
import type { ToolCallDisplay } from '@/types'

vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn(() => Promise.resolve()) }))

vi.mock('@/api', () => ({
  api: {
    approvals: {
      submitDecision: vi.fn().mockResolvedValue(undefined),
    },
    workspace: {
      resolveRef: vi.fn(),
    },
    conversations: {
      getSnapshot: vi.fn(),
    },
  },
}))

function call(toolName: string, args: unknown, status: ToolCallDisplay['status'], over: Partial<ToolCallDisplay> = {}) {
  return {
    call_id: `call-${toolName}-${status}`,
    tool_name: toolName,
    arguments: JSON.stringify(args),
    status,
    ...(status === 'pending' ? { approval_id: 'appr-1' } : {}),
    ...over,
  } satisfies ToolCallDisplay
}

function inBubble(ui: React.ReactNode) {
  return render(<ChatToolPresentationProvider value="bubble">{ui}</ChatToolPresentationProvider>)
}

const panel = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-slot="chat-tool-panel"]')!

describe('tool panels', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('en')
  })

  beforeEach(() => {
    resetEditLocations()
    vi.mocked(api.workspace.resolveRef).mockReset()
    vi.mocked(api.conversations.getSnapshot).mockReset()
    useConversationStore.setState({ sessions: {}, activeId: 'conv' })
    useConversationStore.getState().ensureSession('conv')
  })

  /// The screenshot that started this: a pending command drawn as
  /// `{"command": "cd \"...\" && ...", "description": "..."}`.
  it('draws a command as code and its output in parts, never as JSON', async () => {
    const { container } = inBubble(
      <ToolCallBlock
        data={call('run_command', { command: 'ls -la', description: 'List the directory' }, 'completed', {
          result: 'total 0\n[stderr] warning: slow disk\n[exit code: 2]',
        })}
      />,
    )
    const trigger = screen.getByRole('button', { name: /Run Command/ })
    // Collapsed command trigger shows only the human reason when present.
    expect(trigger.querySelector('[data-slot="tool-arg"]')).toHaveTextContent('List the directory')
    expect(trigger.textContent).not.toContain('ls -la')
    await userEvent.click(trigger)
    const p = panel(container)
    expect(p.querySelector('[data-slot="chat-tool-args"]')).toBeNull()
    expect(p.textContent).not.toContain('"command"')
    expect(p.querySelector('[data-slot="command-code"]')).toHaveTextContent('ls -la')
    expect(p.querySelector('[data-slot="command-output"]')).toHaveTextContent('total 0')
    expect(p.querySelector('[data-slot="command-stderr"]')).toHaveTextContent('warning: slow disk')
    // The trailer is a chip on the trigger so collapsed failed commands still stand out.
    expect(p.textContent).not.toContain('[exit code')
    expect(container.querySelector('[data-slot="chat-tool"]')).toHaveAttribute('data-state', 'output-error')
    expect(screen.getByText('exit 2')).toBeVisible()
    // Short reason is already shown on the trigger, not repeated as a panel title.
    expect(p.querySelector('[data-slot="chat-tool-panel-title"]')).toBeNull()
  })

  /// A hosted agent's shell writes no trailer, and "no exit code" is not
  /// "exit 0".
  it('claims no exit code when the shell wrote none', async () => {
    const { container } = inBubble(
      <ToolCallBlock data={call('Bash', { command: 'echo hi' }, 'completed', { result: 'hi' })} />,
    )
    await userEvent.click(screen.getByRole('button', { name: /Run Command/ }))
    expect(panel(container).textContent).not.toMatch(/exit \d/)
  })

  /// The other screenshot: a deeply nested worktree path on a write waiting to
  /// be approved.
  it('shows a key waiting on a decision its whole path, unclamped', () => {
    const path = '/home/user/projects/acme-backend/.worktrees/feat-api/api/__init__.py'
    const { container } = inBubble(<ToolCallBlock data={call('write_file', { path, content: 'x' }, 'pending')} />)
    const key = container.querySelector<HTMLElement>('[data-slot="chat-tool-trigger"]')!
    const arg = key.querySelector<HTMLElement>('[data-slot="tool-arg"]')!
    expect(arg).toHaveTextContent(path)
    expect(arg.className).not.toMatch(/line-clamp/)
    expect(arg.querySelector('[data-slot="path-dir"]')!.className).not.toMatch(/truncate/)
    expect(arg.querySelector('[data-slot="path-name"]')).toHaveTextContent('__init__.py')
  })

  it('keeps an ordinary key to one line with the file name intact', async () => {
    const pathLabelCss = readFileSync(
      resolve(process.cwd(), 'src/components/yuerchu-ui/components/tool-views/tool-views.css'),
      'utf8',
    )
    expect(pathLabelCss).toMatch(
      /\.ui-path-label:not\(\[data-wrap\]\)\s+\.ui-path-label__dir\s*\{[^}]*text-overflow:\s*ellipsis;\s*white-space:\s*nowrap/s,
    )
    const path = '/home/me/very/deep/directory/structure/for/this/test/turn.rs'
    const { container } = inBubble(<ToolCallBlock data={call('read_file', { path }, 'completed', { result: 'fn' })} />)
    const arg = container.querySelector<HTMLElement>('[data-slot="tool-arg"]')!
    expect(arg.querySelector('[data-slot="path-label"]')).not.toHaveAttribute('data-wrap')
    expect(arg.querySelector('[data-slot="path-dir"]')).toHaveClass('ui-path-label__dir')
    expect(arg.querySelector('[data-slot="path-name"]')).toHaveTextContent('turn.rs')
    // The panel is where the whole path is, since the key could not hold it.
    await userEvent.click(screen.getByRole('button', { name: /Read File/ }))
    expect(panel(container).querySelector('[data-slot="chat-tool-panel-title"]')).toHaveTextContent(path)
  })

  it('numbers a whole-file write from one and puts its stats on the trigger', () => {
    const { container } = inBubble(
      <ToolCallBlock
        data={call('write_file', { path: 'notes/todo.md', content: '# Todo\n- one\n- two\n' }, 'pending')}
      />,
    )
    const p = panel(container)
    // One file, one header: the trigger already names it and carries the stats.
    expect(p.querySelector('[data-slot="file-diff-header"]')).toBeNull()
    expect(container.querySelector('[data-slot="chat-tool-trigger"]')).toHaveTextContent('+3')
    const gutters = Array.from(p.querySelectorAll('[data-slot="file-diff-gutter"]')).map((g) => g.textContent?.trim())
    expect(gutters).toEqual(['1', '2', '3'])
  })

  /// The edit names a string, not a line. The file says where the string is.
  it('places a pending edit by reading the file it is about to change', async () => {
    vi.mocked(api.workspace.resolveRef).mockResolvedValue({
      kind: 'project_file',
      path: 'src/app.py',
      content: 'import os\r\n\r\ndef main():\r\n    return 1\r\n',
      line_start: null,
      line_end: null,
      byte_count: 40,
      line_count: 4,
      token_count: 10,
      truncated: false,
    })
    const { container } = inBubble(
      <ToolCallBlock
        data={call(
          'edit_file',
          { file_path: 'src/app.py', old_string: 'def main():', new_string: 'def main() -> int:' },
          'pending',
        )}
      />,
    )
    await waitFor(() => {
      const gutters = Array.from(panel(container).querySelectorAll('[data-slot="file-diff-gutter"]'))
      expect(gutters.length).toBeGreaterThan(0)
    })
    const first = panel(container).querySelector(
      '[data-slot="file-diff-line"][data-kind="remove"] [data-slot="file-diff-gutter"]',
    )!
    expect(first.textContent?.trim()).toBe('3')
    expect(api.workspace.resolveRef).toHaveBeenCalledWith(
      expect.objectContaining({ conversation_id: 'conv', path: 'src/app.py', line_start: null, line_end: null }),
    )
  })

  /// After the edit ran the file has changed; a number read off it now would
  /// be a guess wearing a gutter.
  it('asks for no file once the edit has run, and draws no numbers', async () => {
    const { container } = inBubble(
      <ToolCallBlock
        data={call('edit_file', { file_path: 'src/app.py', old_string: 'a', new_string: 'b' }, 'completed', {
          result: 'Replaced 1 occurrence(s) in src/app.py',
        })}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: /Edit File/ }))
    expect(api.workspace.resolveRef).not.toHaveBeenCalled()
    expect(panel(container).querySelector('[data-slot="file-diff-gutter"]')).toBeNull()
    // The confirmation is the footer's sentence, not a block of result text.
    expect(panel(container).querySelector('[data-slot="chat-tool-panel-footer"]')).toHaveTextContent(
      'Replaced 1 occurrence(s) in src/app.py',
    )
    expect(panel(container).querySelector('[data-slot="generic-result"]')).toBeNull()
  })

  it('lists glob matches as paths, with the cap as a footnote', async () => {
    const { container } = inBubble(
      <ToolCallBlock
        data={call('glob', { pattern: '**/*.ts' }, 'completed', {
          result: 'src/a.ts\nsrc/lib/b.ts\n\n(showing first 1000 matches)',
        })}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: /Glob Files/ }))
    const list = panel(container).querySelector('[data-slot="file-list-result"]')!
    expect(list.querySelectorAll('[data-slot="path-label"]')).toHaveLength(2)
    expect(list).toHaveTextContent('b.ts')
    expect(panel(container).querySelector('[data-slot="tool-footnote"]')).toHaveTextContent('first 1000')
    expect(panel(container).textContent).not.toContain('(showing first')
  })

  it('reads a directory listing into rows', async () => {
    const { container } = inBubble(
      <ToolCallBlock
        data={call('list_directory', { path: 'src' }, 'completed', {
          result: 'dir          -  lib\nfile    1.2 KB  main.rs',
        })}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: /List Directory/ }))
    const rows = panel(container).querySelectorAll('[data-slot="file-list-entry"]')
    expect(rows).toHaveLength(2)
    expect(rows[1]).toHaveTextContent('main.rs')
    expect(rows[1]).toHaveTextContent('1.2 KB')
  })

  it('puts the decision row in the panel’s footer, wherever it was rendered', () => {
    const { container } = inBubble(
      <ChatTool state="requires-action" defaultExpanded>
        <ChatToolTrigger>Write file</ChatToolTrigger>
        <ChatToolContent>
          <ChatToolPanelBody>
            <div>
              <ChatToolApproval>
                <Button>Deny</Button>
                <Button>Allow</Button>
              </ChatToolApproval>
            </div>
          </ChatToolPanelBody>
        </ChatToolContent>
      </ChatTool>,
    )
    const p = panel(container)
    const footer = p.querySelector('[data-slot="chat-tool-panel-footer"]')!
    expect(footer).toContainElement(p.querySelector('[data-slot="chat-tool-approval-actions"]'))
    expect(
      p.querySelector('[data-slot="chat-tool-panel-body"]')!.querySelector('[data-slot="chat-tool-approval"]'),
    ).toBeNull()
  })
})

describe('every panel opens the same way', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('en')
  })

  beforeEach(() => {
    useConversationStore.setState({ sessions: {}, activeId: 'conv' })
    useConversationStore.getState().ensureSession('conv')
  })

  /// A search used to draw its pattern in the header and then a key/value
  /// table of pattern and path under it — the same values twice, in two
  /// shapes. The trigger names the pattern and match count; the panel header
  /// carries only the extra filters; the body is the matches.
  it('names a search on the trigger with only extra filters in the panel header', async () => {
    const { container } = inBubble(
      <ToolCallBlock
        data={call(
          'search_files',
          { pattern: 'class UserFileBase', path: 'C:/proj/src', max_results: 50 },
          'completed',
          {
            result: 'C:/proj/src/base.py:46:class UserFileBase(SQLModelBase):',
          },
        )}
      />,
    )
    const trigger = screen.getByRole('button', { name: /Search Files/ })
    expect(trigger).toHaveTextContent('class UserFileBase')
    expect(trigger).toHaveTextContent('1 matches')
    await userEvent.click(trigger)
    const p = panel(container)
    // Short pattern is already shown in full on the trigger, not repeated in the panel title.
    expect(p.querySelector('[data-slot="chat-tool-panel-title"]')).toBeNull()
    const meta = p.querySelector('[data-slot="tool-args-meta"]')!
    expect(meta).toHaveTextContent('C:/proj/src')
    expect(meta).toHaveTextContent('50')
    expect(meta.textContent).not.toContain('class UserFileBase')
    expect(p.querySelector('[data-slot="tool-args-list"]')).toBeNull()
    expect(p.querySelector('[data-slot="search-result"]')).toHaveTextContent('class UserFileBase(SQLModelBase):')
  })

  /// A tool with no shape of its own used to open on a bare argument table
  /// and a wall of text. A skill shows its name on the trigger without
  /// repeating it in a second header row, and renders its body as Markdown.
  it('names a skill on the trigger without a redundant header and draws it as prose', async () => {
    const { container } = inBubble(
      <ToolCallBlock
        data={call('load_skill', { skill_name: 'claude-code-plan-review' }, 'completed', {
          result: '# Skill: claude-code-plan-review\n\n## Review procedure\n\n1. Identify the goal.',
        })}
      />,
    )
    const trigger = screen.getByRole('button', { name: /Load Skill/ })
    expect(trigger).toHaveTextContent('claude-code-plan-review')
    await userEvent.click(trigger)
    const p = panel(container)
    expect(p.querySelector('[data-slot="chat-tool-panel-title"]')).toBeNull()
    expect(p.querySelector('[data-slot="tool-args-list"]')).toBeNull()
    expect(within(p).getByRole('heading', { name: 'Review procedure' })).toBeVisible()
    expect(p.querySelector('pre')).toBeNull()
  })

  /// A long argument is a body, not a name: it stays out of the title and
  /// gets a block of its own.
  it('keeps a long argument out of the title and in a block of its own', async () => {
    const prompt = 'x'.repeat(200)
    const { container } = inBubble(
      <ToolCallBlock
        data={call('mcp__notes__append', { prompt, tag: 'daily' }, 'completed', { result: '{"ok":true}' })}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: /notes.*append/i }))
    const p = panel(container)
    expect(p.querySelector('[data-slot="chat-tool-panel-title"]')).toHaveTextContent('daily')
    expect(p.querySelector('[data-slot="tool-args-list"]')).toHaveTextContent(prompt)
    expect(p.querySelector('[data-slot="tool-args-meta"]')).toBeNull()
  })

  it('keeps sandbox escalation warning above approval buttons in bubble mode', () => {
    const { container } = inBubble(
      <ToolCallBlock
        data={call('run_command', { command: 'netsh advfirewall show allprofiles' }, 'pending', {
          retry: { kind: 'sandbox_denied', reason: 'sandbox denied' },
        })}
      />,
    )
    const p = panel(container)
    // No redundant `command` meta header above the highlighted command code block.
    expect(p.querySelector('[data-slot="tool-args-meta"]')).toBeNull()
    const escalation = p.querySelector('[data-slot="approval-escalation"]')!
    const actions = p.querySelector('[data-slot="chat-tool-approval-actions"]')!
    expect(escalation.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  /// In a bubble the panel carries no padding of its own; a block that draws
  /// its sections by hand has to inset each one, or its content sits flush
  /// against the block's edge (`ask_user` in 2026-09; `web_search`/`search_web`
  /// in 2026-12). Every `block` kind registered in `tool-catalog.ts` that
  /// renders a `ChatTool` panel must be covered here so a new custom block
  /// cannot skip this check silently.
  const BUBBLE_BLOCK_CASES: Array<{
    block: BlockKind
    label: string
    name: string
    args: unknown
    status: ToolCallDisplay['status']
    over?: Partial<ToolCallDisplay>
  }> = [
    {
      block: 'ask',
      label: 'ask_user (orphaned)',
      name: 'ask_user',
      args: { questions: [{ id: 'q', question: 'Which one?' }] },
      status: 'orphaned',
    },
    {
      block: 'enter-plan',
      label: 'enter_plan (pending)',
      name: 'enter_plan',
      args: { reason: 'a big change' },
      status: 'pending',
    },
    {
      block: 'exit-plan',
      label: 'exit_plan (pending)',
      name: 'exit_plan',
      args: { plan: '## Summary\n\nRefactor auth.' },
      status: 'pending',
    },
    {
      block: 'todos',
      label: 'update_todos (completed)',
      name: 'update_todos',
      args: { title: 'Checklist', todos: [{ content: 'Item', active_form: 'Doing', status: 'in_progress' }] },
      status: 'completed',
    },
    {
      block: 'hosted-todos',
      label: 'update_steps (completed)',
      name: 'update_steps',
      args: { steps: [{ title: 'Item', status: 'in_progress' }] },
      status: 'completed',
    },
    {
      block: 'web-search',
      label: 'web_search (pending)',
      name: 'web_search',
      args: { query: 'react aria' },
      status: 'pending',
    },
    {
      block: 'web-search',
      label: 'web_search (running)',
      name: 'web_search',
      args: { query: 'react aria' },
      status: 'running',
    },
    {
      block: 'web-search',
      label: 'web_search (orphaned)',
      name: 'web_search',
      args: { query: 'react aria' },
      status: 'orphaned',
    },
    {
      block: 'web-search',
      label: 'web_search (denied)',
      name: 'web_search',
      args: { query: 'react aria' },
      status: 'denied',
      over: { result: 'Denied' },
    },
    {
      block: 'web-search',
      label: 'web_search (error)',
      name: 'web_search',
      args: { query: 'react aria' },
      status: 'error',
      over: { result: 'Network timeout' },
    },
    {
      block: 'web-search',
      label: 'search_web (empty replay)',
      name: 'search_web',
      args: { query: 'react aria', domain: 'react-spectrum.adobe.com' },
      status: 'completed',
      over: { result: '' },
    },
    {
      block: 'web-search',
      label: 'web_search (no results)',
      name: 'web_search',
      args: { query: 'react aria' },
      status: 'completed',
      over: { result: JSON.stringify({ sources: [] }) },
    },
    {
      block: 'web-search',
      label: 'WebSearch (sources + summary)',
      name: 'WebSearch',
      args: { query: 'react aria' },
      status: 'completed',
      over: { result: 'Links: [{"title":"Docs","url":"https://example.com"}]\n\nSummary text.' },
    },
  ]

  it('covers every own-block kind in tool-catalog.ts with the bubble-inset gate', () => {
    // `delegate` renders `SubAgentGroup`, which is its own container rather than a `ChatTool` panel.
    const expected = new Set(
      Object.values(TOOLS)
        .map((ui) => ui.block)
        .filter((b): b is BlockKind => b !== undefined && b !== 'delegate'),
    )
    const covered = new Set(BUBBLE_BLOCK_CASES.map((c) => c.block))
    expect([...expected].sort()).toEqual([...covered].sort())
  })

  it.each(BUBBLE_BLOCK_CASES)(
    'insets every section $label draws inside a bubble',
    async ({ name, args, status, over }) => {
      const toolCallBlockCss = readFileSync(resolve(process.cwd(), 'src/components/chat/tool-call-block.css'), 'utf8')
      const chatToolCss = readFileSync(
        resolve(process.cwd(), 'src/components/yuerchu-ui/components/chat-tool/chat-tool.css'),
        'utf8',
      )
      const toolViewsCss = readFileSync(
        resolve(process.cwd(), 'src/components/yuerchu-ui/components/tool-views/tool-views.css'),
        'utf8',
      )
      expect(toolCallBlockCss).toMatch(/\.m-tool-call-block__bubble-section\s*\{[^}]*padding:\s*10px var\(--space-3\)/s)
      expect(toolCallBlockCss).toMatch(/\.m-tool-call-block__error-result\s*\{[^}]*padding:\s*var\(--space-2\)/s)
      expect(toolCallBlockCss).toMatch(
        /\.m-tool-call-block__markdown-result\s*\{[^}]*padding:\s*var\(--space-2\) var\(--space-3\)/s,
      )
      expect(toolCallBlockCss).toMatch(
        /\.m-tool-call-block__todo-list\s*\{[^}]*padding:\s*var\(--space-2\) var\(--space-3\)/s,
      )
      expect(chatToolCss).toMatch(/\.ui-chat-tool__panel-footer\s*\{[^}]*padding:\s*var\(--space-2\) var\(--space-3\)/s)
      expect(toolViewsCss).toMatch(/\.ui-tool-web\s*\{[^}]*padding:\s*var\(--space-2\) var\(--space-3\)/s)

      const { container } = inBubble(<ToolCallBlock data={call(name, args, status, over)} />)
      const trigger = container.querySelector<HTMLElement>('[data-slot="chat-tool-trigger"]')
      if (trigger?.getAttribute('aria-expanded') === 'false') {
        await userEvent.click(trigger)
      }
      const sections = [...panel(container).children] as HTMLElement[]
      expect(sections.length).toBeGreaterThan(0)
      const isInset = (el: HTMLElement) =>
        el.classList.contains('m-tool-call-block__bubble-section') ||
        el.classList.contains('m-tool-call-block__error-result') ||
        el.classList.contains('m-tool-call-block__markdown-result') ||
        el.classList.contains('ui-chat-tool__panel-footer') ||
        (el.dataset.slot === 'web-search-sources' && el.querySelector('.ui-tool-web') !== null) ||
        (el.classList.contains('ui-chat-tool__panel-body') &&
          el.querySelector('.m-tool-call-block__todo-list') !== null)
      for (const section of sections) {
        expect(isInset(section), `unpadded section in ${name} (${status}): ${section.outerHTML}`).toBe(true)
      }
    },
  )

  it('applies Shiki light and dark token colours to highlighted diff lines', () => {
    const meridianCss = readFileSync(resolve(process.cwd(), 'src/styles/meridian.css'), 'utf8')
    expect(meridianCss).toMatch(
      /\[data-slot='file-diff-highlighted'\]\s+span\[style\][^}]*color:\s*var\(--shiki-light\)/s,
    )
    expect(meridianCss).toMatch(
      /:root\[data-theme='dark'\]\s+\[data-slot='file-diff-highlighted'\]\s+span\[style\][^}]*color:\s*var\(--shiki-dark\)/s,
    )
  })

  it('distinguishes denied and orphaned tool states from errors', () => {
    const { container: deniedView } = inBubble(
      <ToolCallBlock data={call('read_file', { path: '.ssh/id_ed25519' }, 'denied')} />,
    )
    expect(deniedView.querySelector('[data-slot="chat-tool"]')).toHaveAttribute('data-state', 'output-denied')
    expect(deniedView.querySelector('[data-slot="chat-tool-status-icon"]')).toHaveAttribute(
      'data-state',
      'output-denied',
    )

    const { container: orphanedView } = inBubble(
      <ToolCallBlock data={call('run_command', { command: 'git push --force' }, 'orphaned')} />,
    )
    expect(orphanedView.querySelector('[data-slot="chat-tool"]')).toHaveAttribute('data-state', 'output-interrupted')
    expect(orphanedView.querySelector('[data-slot="chat-tool-status-icon"]')).toHaveAttribute(
      'data-state',
      'output-interrupted',
    )
  })

  it('omits default base_path "." on apply_patch while keeping non-default paths', () => {
    const patch = '*** Begin Patch\n*** Update File: src/a.ts\n@@\n-old\n+new\n*** End Patch'
    const { container: dotView } = inBubble(
      <ToolCallBlock data={call('apply_patch', { base_path: '.', patch }, 'pending')} />,
    )
    expect(panel(dotView).querySelector('[data-slot="tool-args-meta"]')).toBeNull()

    const { container: subView } = inBubble(
      <ToolCallBlock data={call('apply_patch', { base_path: 'src-tauri', patch }, 'pending')} />,
    )
    expect(panel(subView).querySelector('[data-slot="tool-args-meta"]')).toHaveTextContent('src-tauri')
  })

  it('offers a copy button on read_file results and uses unified status icons on web_search and ask_user', async () => {
    const { container: readView } = inBubble(
      <ToolCallBlock
        data={call('read_file', { path: 'src/app.ts' }, 'completed', { result: 'export const x = 1\n' })}
      />,
    )
    await userEvent.click(within(readView).getByRole('button', { name: /Read File/ }))
    expect(within(panel(readView)).getByRole('button', { name: /Copy/i })).toBeVisible()

    const { container: webView } = inBubble(
      <ToolCallBlock
        data={call('web_search', { query: 'react aria' }, 'completed', {
          result: JSON.stringify({ sources: [{ title: 'Docs', url: 'https://example.com' }] }),
        })}
      />,
    )
    expect(webView.querySelector('[data-slot="chat-tool-status-icon"]')).toHaveAttribute(
      'data-state',
      'output-available',
    )

    const { container: askView } = inBubble(
      <ToolCallBlock
        data={call('ask_user', { questions: [{ id: 'q1', question: 'Env?' }] }, 'completed', {
          result: JSON.stringify({ q1: 'staging' }),
        })}
      />,
    )
    expect(askView.querySelector('[data-slot="chat-tool-status-icon"]')).toHaveAttribute(
      'data-state',
      'output-available',
    )
  })

  it('renders Antigravity update_steps as a formatted task checklist instead of a raw table', async () => {
    const { container } = inBubble(
      <ToolCallBlock
        data={call(
          'update_steps',
          {
            steps: [
              { status: 'done', title: 'Fix percent-decoded cwd' },
              { status: 'in_progress', title: 'Build MSI installer' },
              { status: 'pending', title: 'Import AGY sessions' },
              { status: 'skipped', title: 'Optional cleanup' },
            ],
          },
          'completed',
        )}
      />,
    )
    expect(container.querySelector('[data-slot="todo-title"]')).toHaveTextContent('Task Steps')
    expect(container.querySelector('[data-slot="todo-progress"]')).toHaveTextContent('2/4')
    const items = container.querySelectorAll('[data-slot="todo-item"]')
    expect(items).toHaveLength(4)
    expect(items[0]).toHaveAttribute('data-status', 'completed')
    expect(items[1]).toHaveAttribute('data-status', 'in_progress')
    expect(items[2]).toHaveAttribute('data-status', 'pending')
    expect(items[3]).toHaveTextContent('Optional cleanup (Skipped)')
  })

  it('formats Antigravity PascalCase read_file, run_command, edit_file, search_web, and ask_question cards', async () => {
    // 1. read_file with Path/StartLine/EndLine and Showing lines header
    const { container: readView } = inBubble(
      <ToolCallBlock
        data={call('read_file', { Path: 'C:/repo/src/import.rs', StartLine: 70, EndLine: 72 }, 'completed', {
          result: 'Showing lines 70-72 of 100\n70: let a = 1;\n71: let b = 2;\n',
        })}
      />,
    )
    expect(readView.querySelector('[data-slot="path-name"]')).toHaveTextContent('import.rs')
    await userEvent.click(within(readView).getByRole('button', { name: /Read File/ }))
    const readPanel = panel(readView)
    expect(readPanel.querySelector('[data-slot="tool-args-meta"]')).toHaveTextContent('Start Line')
    expect(readPanel.querySelector('[data-slot="tool-args-meta"]')).toHaveTextContent('End Line')
    const lineNos = Array.from(readPanel.querySelectorAll('[data-slot="numbered-code-line-number"]')).map(
      (n) => n.textContent,
    )
    expect(lineNos).toEqual(['70', '71'])
    expect(readPanel.textContent).not.toContain('Showing lines 70-72')

    // 2. run_command with CommandLine and toolSummary
    const { container: cmdView } = inBubble(
      <ToolCallBlock
        data={call(
          'run_command',
          { CommandLine: 'cargo test -p meridian-core', Cwd: 'C:/repo', toolSummary: 'Run core tests' },
          'completed',
          { result: 'ok' },
        )}
      />,
    )
    expect(cmdView.querySelector('[data-slot="tool-arg"]')).toHaveTextContent('Run core tests')
    expect(cmdView.querySelector('[data-slot="chat-tool-trigger"]')?.textContent).not.toContain(
      'cargo test -p meridian-core',
    )
    await userEvent.click(within(cmdView).getByRole('button', { name: /Run Command/ }))
    const cmdPanel = panel(cmdView)
    expect(cmdPanel.querySelector('[data-slot="command-code"]')).toHaveTextContent('cargo test -p meridian-core')
    expect(cmdPanel.querySelector('[data-slot="chat-tool-panel-title"]')).toBeNull()
    expect(cmdPanel.querySelector('[data-slot="tool-args-meta"]')).toHaveTextContent('Working Directory')
    expect(cmdPanel.querySelector('[data-slot="tool-args-meta"]')?.textContent).not.toContain('toolSummary')

    // 3. edit_file with Path / Target / Replacement renders FileDiffCard and hides raw fields
    const { container: editView } = inBubble(
      <ToolCallBlock
        data={call('edit_file', { Path: 'C:/repo/src/a.rs', Target: 'old_line', Replacement: 'new_line' }, 'completed')}
      />,
    )
    expect(editView.querySelector('[data-slot="path-name"]')).toHaveTextContent('a.rs')
    expect(editView.querySelector('[data-slot="file-diff-added"]')).toHaveTextContent('+1')
    expect(editView.querySelector('[data-slot="file-diff-removed"]')).toHaveTextContent('-1')
    await userEvent.click(within(editView).getByRole('button', { name: /Edit File/ }))
    expect(panel(editView).querySelector('[data-slot="file-diff"]')).toBeInTheDocument()
    expect(panel(editView).querySelector('[data-slot="tool-args-list"]')).toBeNull()

    // 4. search_web completed with empty replay result stays output-available (not output-error)
    const { container: webView } = inBubble(
      <ToolCallBlock
        data={call('search_web', { query: 'antigravity acp', domain: 'antigravity.google' }, 'completed', {
          result: '',
        })}
      />,
    )
    expect(webView.querySelector('[data-slot="chat-tool"]')).toHaveAttribute('data-state', 'output-available')
    expect(webView.querySelector('[data-slot="web-search-domain"]')).toHaveTextContent('antigravity.google')

    // 5. ask_question with string[] options and empty replay result shows questions cleanly
    const { container: askView } = inBubble(
      <ToolCallBlock
        data={call(
          'ask_question',
          {
            questions: [{ question: 'Which mode?', options: ['Strict ACP v1', 'Custom'], is_multi_select: false }],
          },
          'completed',
          { result: '' },
        )}
      />,
    )
    expect(askView.querySelector('[data-slot="ask-user-summary"]')).toHaveTextContent('Which mode?')
    await userEvent.click(within(askView).getByRole('button', { name: /Question/ }))
    expect(panel(askView).querySelector('[data-slot="ask-user-answer-question"]')).toHaveTextContent('Which mode?')
    expect(panel(askView).querySelector('[data-slot="ask-user-answer-value"]')).toHaveTextContent(
      'Strict ACP v1 · Custom',
    )

    // 6. update_focus displays translated label and focus text
    const { container: focusView } = inBubble(
      <ToolCallBlock
        data={call('update_focus', { focus: 'Inspecting shared vendor capacity' }, 'error', {
          result: 'unknown tool: "update_focus"',
        })}
      />,
    )
    expect(focusView.querySelector('[data-slot="tool-label"]')).toHaveTextContent('Update Focus')
    expect(focusView.querySelector('[data-slot="tool-arg"]')).toHaveTextContent('Inspecting shared vendor capacity')
  })
})
