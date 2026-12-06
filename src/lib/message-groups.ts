import { blocksOf, isBlockingCall, markQueued, type Turn } from '@/lib/turns'
import type { ContentBlock, ToolCallDisplay } from '@/types'
import { toolUi, type FoldKind } from '@/lib/tool-catalog'

/**
 * What a turn's answer looks like, as a flat list of bubbles.
 *
 * A projection, not a container. The transcript is drawn the way an instant
 * messenger draws a conversation — consecutive messages from one speaker stack
 * into a group with one avatar — and the shape of each bubble (which corners
 * are rounded, whether it carries the group's header, whether it is the one the
 * stream is writing into) is decided here as data and read back off
 * `data-position` by CSS. The components below this stay stateless; the DOM
 * stays flat.
 *
 * Grouping used to be a container component reading `isFirstInGroup` off its
 * neighbours. That kept the rule in three places — the row deciding to draw an
 * avatar, the row deciding to draw a header, and the turn deciding which rows
 * were adjacent — and they disagreed exactly where a hosted session's rows
 * changed model mid-turn.
 */

export type BubblePosition = 'single' | 'first' | 'middle' | 'last'

/** The three kinds of call that are folded into a badge rather than drawn as
 *  keys. Their order is the order the badges are drawn in. */
export type { FoldKind }

/**
 * Calls the reader did not need to see one by one: a run of file reads, of
 * searches, of commands that ran and returned. Drawn as one badge under the
 * bubble's prose — "viewed 10 files" — that opens into the keys on demand.
 *
 * The calls themselves are here, in order, so opening the badge draws exactly
 * the keys that would otherwise have been on the keyboard. Until then nothing
 * of them is rendered, which is what this is for: a research turn reads sixty
 * files, and sixty closed panels each holding a highlighted file is a page
 * that stops scrolling.
 */
export interface FoldedCalls {
  kind: FoldKind
  /** Stable across re-renders and reloads: the first folded call's id. */
  key: string
  tools: ToolCallDisplay[]
  /** What the badge says it did: distinct files for reads, calls otherwise. */
  count: number
}

export type BubbleModel =
  | {
      kind: 'text'
      key: string
      messageId: string
      /** One Markdown segment. A channel reply splits on `\n---\n` into several
       *  bubbles, which is why this is a segment rather than the whole block. */
      text: string
      thinking: string[]
      /** The calls drawn as keys. Folded ones are in `folded` instead. */
      tools: ToolCallDisplay[]
      /** `markQueued` over the whole turn, sliced to this bubble's keys. */
      queued: boolean[]
      folded: FoldedCalls[]
      createdAt: number
      position: BubblePosition
      /** The one bubble the live stream is writing into. */
      isStreaming: boolean
    }
  | {
      /** Reasoning or tool calls that no prose introduced: a row that opened
       *  straight on a call. Drawn as a keyboard with no bubble behind it. */
      kind: 'tools-only'
      key: string
      messageId: string
      thinking: string[]
      tools: ToolCallDisplay[]
      queued: boolean[]
      folded: FoldedCalls[]
      createdAt: number
      position: BubblePosition
      isStreaming: boolean
    }
  | {
      /** A row that did nothing but folded calls, with no prose before it to
       *  hang the badges under and no key left to draw: a bubble holding only
       *  the badges and the time. */
      kind: 'summary'
      key: string
      messageId: string
      folded: FoldedCalls[]
      createdAt: number
      position: BubblePosition
      isStreaming: false
    }
  | {
      /** A consecutive run of 2+ settled intermediate work bubbles (reasoning
       *  and/or tool calls with no prose) collapsed into a single QQ-style
       *  merged record card. Clicking opens the underlying steps in a drawer. */
      kind: 'record'
      key: string
      messageId: string
      steps: BubbleModel[]
      createdAt: number
      position: BubblePosition
      isStreaming: false
    }
  | {
      /** A sticker is outside the bubble, the way a messenger draws one — it is
       *  its own picture, not text to wrap a rectangle around. It joins the
       *  group but takes no corner treatment. */
      kind: 'sticker'
      key: string
      messageId: string
      stickerId: string
      name: string | null
      createdAt: number
      position: BubblePosition
      isStreaming: false
    }
  | {
      /** The model is between a tool returning and speaking again. Drawn as
       *  the next bubble of the run with a spinner in it — the typing
       *  indicator — so the sign of life is where the answer will appear and
       *  the avatar sits beside it. See `awaitingModel`. */
      kind: 'working'
      key: string
      messageId: string | null
      createdAt: number
      position: BubblePosition
      isStreaming: true
    }

export interface AssistantGroup {
  /** The first row's id: stable for keys, and what the group's avatar names. */
  id: string
  modelId: string | null
  bubbles: BubbleModel[]
  /** The rows this group was built from, in order. */
  messageIds: string[]
}

export interface BuildGroupsOptions {
  /** Split text bubbles on `\n---\n`. Only an archived channel reply means
   *  that: in an ordinary chat a Markdown rule is part of one message. */
  channel?: boolean
  /** A hosted session is named by its agent rather than per-row model ids, so
   *  a mid-turn model label change never cuts the bubble run. */
  hosted?: boolean
}

/** Chat text is paragraphs; a run of text blocks reads as one bubble until a
 *  call or a reasoning block interrupts it. */
type OpenBubble = Extract<BubbleModel, { kind: 'text' | 'tools-only' }>

/**
 * Which calls fold, by tool name. The capitalised names are Claude Code's,
 * reaching us through a hosted session.
 *
 * The test is that the call is low-risk *and* finished: a read, a search, or
 * a command that has already run and returned — which for a command means it
 * was approved, or allowed by a rule the user set. Nothing that writes, nothing
 * that reaches the network on its own account (`web_search` carries sources
 * the reader was promised, `WebFetch` is a request to an arbitrary host), and
 * nothing from MCP or the custom registry, whose names say nothing about what
 * they do.
 */
const FOLD_ORDER: FoldKind[] = ['commands', 'files', 'searches', 'skills', 'memory', 'context']

/** A call that needs nothing more from anyone is folded; every other state —
 *  waiting, running, refused, failed, cut off — is a key, because each of
 *  those is something the reader may need to see or act on. */
export function foldKindOf(tool: ToolCallDisplay): FoldKind | null {
  if (tool.status !== 'completed') return null
  // Finished as a call, not as a command: what came back is a task id, and
  // the command is still running. Folded into "ran N commands" it would read
  // as done — the one thing it is not.
  if (startsInBackground(tool)) return null
  // A read that came back with a picture is not "viewed N files": the picture
  // is the thing to look at, and a badge would keep it out of the DOM.
  if (tool.media !== undefined && tool.media.length > 0) return null
  return toolUi(tool.tool_name)?.fold ?? null
}

/** A command started in the background, ours (`run_in_background`) or
 *  Antigravity's (`IsDaemon`). */
export function startsInBackground(tool: ToolCallDisplay): boolean {
  try {
    const args: unknown = JSON.parse(tool.arguments)
    if (typeof args !== 'object' || args === null) return false
    const record = args as Record<string, unknown>
    return record.run_in_background === true || record.IsDaemon === true
  } catch {
    return false
  }
}

/**
 * Consecutive assistant rows under one question, grouped by the model that
 * wrote them and cut into bubbles.
 *
 * The cut follows the engine's own rhythm. One assistant row is one model
 * response: the prose it opened with, then the calls it made. So a bubble is a
 * run of text with the calls that followed it hanging off its keyboard, and a
 * new run of text after those calls is the next bubble. Reasoning that comes
 * *before* the prose in a row attaches to that prose too — it is the thinking
 * behind that bubble, and a keyboard is where it is looked up — while a row
 * that never gets to prose leaves a keyboard with nothing above it.
 */
export function buildAssistantGroups(turn: Turn, options: BuildGroupsOptions = {}): AssistantGroup[] {
  const messages = turn.assistantMessages
  if (messages.length === 0) {
    // The first second after the question: nothing to draw but the sign that
    // something is coming, in a group of its own with the avatar beside it.
    return awaitingModel(turn) ? [workingGroup(turn, null)] : []
  }

  // Queued-ness is a fact about the whole turn's sequence of calls, not about
  // one bubble's, so it is computed once here and dealt out below.
  const statuses: ToolCallDisplay['status'][] = []
  for (const m of messages) {
    for (const b of blocksOf(m)) if (b.type === 'tool_call') statuses.push(b.data.status)
  }
  const queuedFlags = markQueued(statuses)
  let cursor = 0
  const nextQueued = () => queuedFlags[cursor++] ?? false

  const groups: AssistantGroup[] = []
  let group: AssistantGroup | null = null
  let open: OpenBubble | null = null

  const close = () => {
    open = null
  }

  for (const m of messages) {
    if (!group) {
      close()
      group = { id: m.id, modelId: m.model_id, bubbles: [], messageIds: [] }
      groups.push(group)
    } else if (!options.hosted && m.model_id !== null) {
      // An unknown (`null`) model id is not a different model: keep the run
      // intact rather than cutting the bubble stack mid-turn, and fill the
      // group's model once a row names it. Only two distinct named models split
      // the run.
      if (group.modelId === null) {
        group.modelId = m.model_id
      } else if (group.modelId !== m.model_id) {
        close()
        group = { id: m.id, modelId: m.model_id, bubbles: [], messageIds: [] }
        groups.push(group)
      }
    }
    const g: AssistantGroup = group
    g.messageIds.push(m.id)
    // A row that only searched has nothing to say in words: the search summary
    // is the answer, and the reasoning behind it would be a second answer.
    const blocks = hideThinkingForSearchOnly(blocksOf(m))
    let segment = 0
    const keyFor = () => `${m.id}:${segment++}`

    // A new row is a new response; whatever bubble the last row left open is
    // done, and reasoning does not carry across the boundary.
    close()
    let pendingThinking: string[] = []

    for (const block of blocks) {
      if (block.type === 'thinking') {
        // After prose, or between two calls of one response: it belongs to the
        // bubble it sits in. Before anything: it waits for the prose to come.
        if (open) open.thinking.push(block.text)
        else pendingThinking.push(block.text)
        continue
      }
      if (block.type === 'text') {
        if (!block.text.trim()) continue
        const segments = options.channel ? splitChannelBubbles(block.text) : [block.text]
        for (const text of segments) {
          if (open && open.kind === 'text' && open.tools.length === 0 && !options.channel) {
            // Two text blocks in a row are one paragraph run.
            open.text = `${open.text}\n\n${text}`
            continue
          }
          close()
          open = {
            kind: 'text',
            key: keyFor(),
            messageId: m.id,
            text,
            thinking: pendingThinking,
            tools: [],
            queued: [],
            folded: [],
            createdAt: m.created_at,
            position: 'single',
            isStreaming: false,
          }
          pendingThinking = []
          g.bubbles.push(open)
        }
        continue
      }
      if (block.type === 'tool_call') {
        const queued = nextQueued()
        // An active question is an interactive form, not a tool key stitched
        // onto a chat bubble — give it its own standalone entry in the run.
        const standaloneAsk = toolUi(block.data.tool_name)?.ask === true && block.data.status === 'pending'
        if (standaloneAsk) {
          close()
          g.bubbles.push({
            kind: 'tools-only',
            key: keyFor(),
            messageId: m.id,
            thinking: pendingThinking,
            tools: [block.data],
            queued: [queued],
            folded: [],
            createdAt: m.created_at,
            position: 'single',
            isStreaming: false,
          })
          pendingThinking = []
          continue
        }
        if (!open) {
          open = {
            kind: 'tools-only',
            key: keyFor(),
            messageId: m.id,
            thinking: pendingThinking,
            tools: [],
            queued: [],
            folded: [],
            createdAt: m.created_at,
            position: 'single',
            isStreaming: false,
          }
          pendingThinking = []
          g.bubbles.push(open)
        }
        open.tools.push(block.data)
        open.queued.push(queued)
        continue
      }
      if (block.type === 'sticker') {
        close()
        g.bubbles.push({
          kind: 'sticker',
          key: keyFor(),
          messageId: m.id,
          stickerId: block.sticker_id,
          name: block.name ?? null,
          createdAt: m.created_at,
          position: 'single',
          isStreaming: false,
        })
      }
    }

    // Reasoning with nothing after it yet — the model is still thinking, or it
    // thought and then stopped. Either way it needs a keyboard to live on.
    if (pendingThinking.length > 0) {
      g.bubbles.push({
        kind: 'tools-only',
        key: keyFor(),
        messageId: m.id,
        thinking: pendingThinking,
        tools: [],
        queued: [],
        folded: [],
        createdAt: m.created_at,
        position: 'single',
        isStreaming: false,
      })
    }
  }

  const lastGroupIndex = groups.length - 1
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi]
    const isLiveGroup = turn.status === 'streaming' && gi === lastGroupIndex
    g.bubbles = collapseWorkRecords(foldBubbles(g.bubbles), isLiveGroup)
  }

  if (turn.status === 'streaming') {
    const lastGroup = groups[groups.length - 1]
    const last = lastGroup.bubbles[lastGroup.bubbles.length - 1]
    const lastRow = messages[messages.length - 1]
    const lastRowBlocks = lastRow ? blocksOf(lastRow) : []
    const tailBlock = lastRowBlocks[lastRowBlocks.length - 1]
    // Prose is being written only while nothing has followed it: a call after
    // the text means the text was finished before the call was made, and the
    // cursor has no business blinking in a sentence that ended a minute ago.
    // Leading folded calls merged forward from earlier rounds do not mean this
    // prose has ended — only a tool call after the text does.
    // A keyboard with only reasoning is the thought still being written.
    if (last && last.kind === 'text' && last.tools.length === 0 && tailBlock?.type === 'text') {
      last.isStreaming = true
    }
    if (last && last.kind === 'tools-only' && last.tools.length === 0 && last.folded.length === 0) {
      last.isStreaming = true
    }
  }

  if (awaitingModel(turn)) {
    const lastGroup = groups[groups.length - 1]
    const lastRow = messages[messages.length - 1]
    lastGroup.bubbles.push(workingBubble(turn, lastRow.id, lastRow.created_at))
  }

  for (const g of groups) assignPositions(g.bubbles)

  return groups
}

function workingBubble(turn: Turn, messageId: string | null, createdAt: number): BubbleModel {
  return { kind: 'working', key: `${turn.id}:working`, messageId, createdAt, position: 'single', isStreaming: true }
}

function workingGroup(turn: Turn, modelId: string | null): AssistantGroup {
  return {
    id: `${turn.id}:working`,
    modelId,
    bubbles: [workingBubble(turn, null, turn.userMessage?.created_at ?? 0)],
    messageIds: [],
  }
}

/**
 * Takes the low-risk finished calls off every keyboard and puts them on a
 * badge instead.
 *
 * A row that had nothing else — no prose, no reasoning, no key left once its
 * reads are folded — is not worth a bubble of its own. It joins the bubble
 * before it when that bubble can take badges *and* has no keys of its own:
 * badges sit under the prose and keys sit under the badges, so folding a row's
 * reads into a bubble that already has a key would draw them above a call
 * they were made after. A bubble that is only reasoning takes them too — the
 * thought at its head, the reads it led to at its foot. Otherwise it stands as
 * a summary bubble, which is a bubble in the run for the corners' sake and a
 * badge line for the reader's.
 */
function foldBubbles(bubbles: BubbleModel[]): BubbleModel[] {
  const out: BubbleModel[] = []
  for (const b of bubbles) {
    if (b.kind !== 'text' && b.kind !== 'tools-only') {
      out.push(b)
      continue
    }
    const keys: ToolCallDisplay[] = []
    const queued: boolean[] = []
    const byKind = new Map<FoldKind, ToolCallDisplay[]>()
    b.tools.forEach((tool, i) => {
      const kind = foldKindOf(tool)
      if (kind === null) {
        keys.push(tool)
        queued.push(b.queued[i])
        return
      }
      const list = byKind.get(kind)
      if (list) list.push(tool)
      else byKind.set(kind, [tool])
    })
    b.tools = keys
    b.queued = queued
    b.folded = FOLD_ORDER.flatMap((kind) => {
      const tools = byKind.get(kind)
      return tools ? [{ kind, key: `fold:${kind}:${tools[0].call_id}`, tools, count: countOf(kind, tools) }] : []
    })

    const bare = b.kind === 'tools-only' && b.tools.length === 0 && b.thinking.length === 0 && b.folded.length > 0
    if (!bare) {
      // A leading summary of background setup calls (e.g. loading a skill or
      // reading files before speaking) attaches into the reply bubble that
      // immediately follows rather than standing alone as an empty bubble.
      const prev = out[out.length - 1]
      if (b.kind === 'text' && prev?.kind === 'summary') {
        out.pop()
        b.folded = mergeFolded(prev.folded, b.folded)
      }
      out.push(b)
      continue
    }
    const prev = out[out.length - 1]
    const takesBadges =
      prev &&
      (prev.kind === 'summary' || ((prev.kind === 'text' || prev.kind === 'tools-only') && prev.tools.length === 0))
    if (prev && takesBadges) {
      prev.folded = mergeFolded(prev.folded, b.folded)
      continue
    }
    out.push({
      kind: 'summary',
      key: b.key,
      messageId: b.messageId,
      folded: b.folded,
      createdAt: b.createdAt,
      position: 'single',
      isStreaming: false,
    })
  }
  return out
}

type CollapsibleWorkBubble = Extract<BubbleModel, { kind: 'tools-only' | 'summary' }>

/**
 * Whether a bubble is settled intermediate work (no prose, nothing actively
 * running or waiting on the user, and no standalone rich content such as media,
 * questions, sub-agent delegations, or plan-review navigation).
 */
function isCollapsibleWorkStep(bubble: BubbleModel, isLiveTail: boolean): bubble is CollapsibleWorkBubble {
  if (bubble.kind === 'summary') return true
  if (bubble.kind !== 'tools-only') return false
  if (isLiveTail && bubble.thinking.length > 0 && bubble.tools.length === 0 && bubble.folded.length === 0) {
    return false
  }
  for (const tool of bubble.tools) {
    if (isBlockingCall(tool)) return false
    if (tool.status === 'running' || tool.status === 'approved' || tool.status === 'awaiting_parent') return false
    if (tool.media !== undefined && tool.media.length > 0) return false
    const ui = toolUi(tool.tool_name)
    if (ui?.ask === true) return false
    if (ui?.block === 'delegate' || ui?.block === 'exit-plan') return false
  }
  return true
}

/**
 * Collapses consecutive runs of 2+ settled intermediate work bubbles into a
 * single QQ-style merged record card so long multi-step investigations without
 * prose do not stack a wall of separate bubbles in the transcript.
 */
function collapseWorkRecords(bubbles: BubbleModel[], streaming: boolean): BubbleModel[] {
  const out: BubbleModel[] = []
  let run: CollapsibleWorkBubble[] = []

  const flush = () => {
    if (run.length === 0) return
    if (run.length === 1) {
      out.push(run[0])
    } else {
      assignPositions(run)
      let createdAt = 0
      for (const step of run) {
        if (step.createdAt > 0) createdAt = step.createdAt
      }
      out.push({
        kind: 'record',
        key: `record:${run[0].key}`,
        messageId: run[0].messageId,
        steps: run,
        createdAt,
        position: 'single',
        isStreaming: false,
      })
    }
    run = []
  }

  for (let i = 0; i < bubbles.length; i++) {
    const b = bubbles[i]
    const isLiveTail = streaming && i === bubbles.length - 1
    if (isCollapsibleWorkStep(b, isLiveTail)) {
      run.push(b)
    } else {
      flush()
      out.push(b)
    }
  }
  flush()
  return out
}

export function mergeFolded(into: FoldedCalls[], more: FoldedCalls[]): FoldedCalls[] {
  const byKind = new Map<FoldKind, ToolCallDisplay[]>()
  for (const f of [...into, ...more]) {
    const list = byKind.get(f.kind)
    if (list) list.push(...f.tools)
    else byKind.set(f.kind, [...f.tools])
  }
  return FOLD_ORDER.flatMap((kind) => {
    const tools = byKind.get(kind)
    return tools ? [{ kind, key: `fold:${kind}:${tools[0].call_id}`, tools, count: countOf(kind, tools) }] : []
  })
}

/** "Viewed 10 files" counts files, not reads: the same file read twice in two
 *  ranges is one file. A read whose path cannot be made out counts as one. */
function countOf(kind: FoldKind, tools: ToolCallDisplay[]): number {
  if (kind !== 'files') return tools.length
  const paths = new Set<string>()
  let unnamed = 0
  for (const tool of tools) {
    const path = pathOf(tool)
    if (path === null) unnamed += 1
    else paths.add(path)
  }
  return paths.size + unnamed
}

function pathOf(tool: ToolCallDisplay): string | null {
  try {
    const args: unknown = JSON.parse(tool.arguments)
    if (typeof args !== 'object' || args === null) return null
    const { path, file_path } = args as { path?: unknown; file_path?: unknown }
    const value = typeof path === 'string' ? path : typeof file_path === 'string' ? file_path : ''
    return value.trim() === '' ? null : value
  } catch {
    return null
  }
}

/** Stickers sit outside the corner treatment: a group of `[text, sticker,
 *  text]` is two single bubbles with a picture between them, not a run whose
 *  middle happens to be a picture. */
function assignPositions(bubbles: BubbleModel[]): void {
  const runs: BubbleModel[][] = []
  let run: BubbleModel[] = []
  for (const b of bubbles) {
    if (b.kind === 'sticker') {
      if (run.length > 0) runs.push(run)
      run = []
      continue
    }
    run.push(b)
  }
  if (run.length > 0) runs.push(run)
  for (const r of runs) {
    if (r.length === 1) {
      r[0].position = 'single'
      continue
    }
    r.forEach((b, i) => {
      b.position = i === 0 ? 'first' : i === r.length - 1 ? 'last' : 'middle'
    })
  }
}

function hideThinkingForSearchOnly(blocks: ContentBlock[]): ContentBlock[] {
  const hasWebSearch = blocks.some((b) => b.type === 'tool_call' && toolUi(b.data.tool_name)?.block === 'web-search')
  if (!hasWebSearch) return blocks
  const hasText = blocks.some((b) => b.type === 'text' && b.text.trim())
  return hasText ? blocks : blocks.filter((b) => b.type !== 'thinking')
}

/** The `\n---\n` bubble-splitting protocol used by archived channel replies. */
function splitChannelBubbles(text: string): string[] {
  const segments = text
    .split(/\n---\n/)
    .map((s) => s.trim())
    .filter(Boolean)
  return segments.length > 0 ? segments : [text]
}

/**
 * Whether the turn is between a tool returning and the model speaking again.
 *
 * Nothing in the viewport moves then: the answer has not started, and the
 * reader has long since scrolled past whatever said "processing". Approving a
 * call lands exactly here — the decision row resolves and the screen goes
 * still, leaving the stop button as the only sign the turn is alive. This is
 * what puts a `working` bubble at the end of the run.
 *
 * Not while the model is visibly thinking, whose own panel is already the
 * sign; and not for a turn waiting on the user, which is not alive in the
 * sense that matters here. A turn that has produced nothing at all counts —
 * that is the first second after the question, and the longest-feeling one.
 */
export function awaitingModel(turn: Turn): boolean {
  if (turn.status !== 'streaming' || turn.result) return false
  const last = turn.assistantMessages[turn.assistantMessages.length - 1]
  if (!last) return true
  const blocks = blocksOf(last)
  const tail = blocks[blocks.length - 1]
  return !tail || tail.type === 'tool_call'
}

/**
 * What "copy" copies when it is aimed at one bubble: that bubble's prose, as
 * the Markdown the model wrote, and nothing else. `null` for a bubble with no
 * prose — a bare keyboard, a summary, a sticker, the typing indicator — which
 * therefore offers no copy at all.
 *
 * The scope is the bubble, never the turn. Copy used to join every bubble's
 * prose, so right-clicking the last bubble of a turn that had worked through
 * several steps put the first step's "let me look" at the top of the clipboard.
 */
export function bubbleCopyText(bubble: BubbleModel): string | null {
  return bubble.kind === 'text' && bubble.text.trim() ? bubble.text : null
}

/**
 * What the turn's own copy button copies: its conclusion — the prose after the
 * last tool call (`TurnResult.text`), which is what sits directly above the
 * footer that button lives in. A turn with no conclusion (stopped, or blocked
 * on the user) falls back to its last bubble of prose, still one bubble and
 * never the whole run.
 */
export function turnCopyText(turn: Turn, groups: AssistantGroup[]): string {
  if (turn.result?.text) return turn.result.text
  for (let g = groups.length - 1; g >= 0; g--) {
    const bubbles = groups[g].bubbles
    for (let b = bubbles.length - 1; b >= 0; b--) {
      const text = bubbleCopyText(bubbles[b])
      if (text !== null) return text
    }
  }
  return ''
}

function sameArray<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function sameFolded(a: readonly FoldedCalls[], b: readonly FoldedCalls[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].kind !== b[i].kind || a[i].key !== b[i].key || a[i].count !== b[i].count) return false
    if (!sameArray(a[i].tools, b[i].tools)) return false
  }
  return true
}

function sameBubble(a: BubbleModel, b: BubbleModel): boolean {
  if (a === b) return true
  if (
    a.kind !== b.kind ||
    a.key !== b.key ||
    a.messageId !== b.messageId ||
    a.createdAt !== b.createdAt ||
    a.position !== b.position ||
    a.isStreaming !== b.isStreaming
  ) {
    return false
  }
  switch (a.kind) {
    case 'text': {
      const bb = b as Extract<BubbleModel, { kind: 'text' }>
      return (
        a.text === bb.text &&
        sameArray(a.thinking, bb.thinking) &&
        sameArray(a.tools, bb.tools) &&
        sameArray(a.queued, bb.queued) &&
        sameFolded(a.folded, bb.folded)
      )
    }
    case 'tools-only': {
      const bb = b as Extract<BubbleModel, { kind: 'tools-only' }>
      return (
        sameArray(a.thinking, bb.thinking) &&
        sameArray(a.tools, bb.tools) &&
        sameArray(a.queued, bb.queued) &&
        sameFolded(a.folded, bb.folded)
      )
    }
    case 'summary': {
      const bb = b as Extract<BubbleModel, { kind: 'summary' }>
      return sameFolded(a.folded, bb.folded)
    }
    case 'record': {
      const bb = b as Extract<BubbleModel, { kind: 'record' }>
      if (a.steps.length !== bb.steps.length) return false
      for (let i = 0; i < a.steps.length; i++) {
        if (!sameBubble(a.steps[i], bb.steps[i])) return false
      }
      return true
    }
    case 'sticker': {
      const bb = b as Extract<BubbleModel, { kind: 'sticker' }>
      return a.stickerId === bb.stickerId && a.name === bb.name
    }
    case 'working':
      return true
  }
}

/**
 * Reuses prior `AssistantGroup` and `BubbleModel` references wherever content is
 * unchanged, so `React.memo` on `AssistantGroupView` and `AssistantBubble` skips
 * settled bubbles while the tail of the active turn streams every 24 ms.
 */
export function reconcileAssistantGroups(prev: AssistantGroup[], next: AssistantGroup[]): AssistantGroup[] {
  if (prev.length === 0) return next
  const prevById = new Map<string, AssistantGroup>()
  for (const g of prev) prevById.set(g.id, g)

  let allGroupsSame = prev.length === next.length
  const out = next.map((g, gi) => {
    const oldGroup = prevById.get(g.id)
    if (!oldGroup) {
      allGroupsSame = false
      return g
    }
    const prevBubblesByKey = new Map<string, BubbleModel>()
    for (const b of oldGroup.bubbles) prevBubblesByKey.set(b.key, b)

    let allBubblesSame = oldGroup.bubbles.length === g.bubbles.length
    const bubbles = g.bubbles.map((b, bi) => {
      const oldBubble = prevBubblesByKey.get(b.key)
      if (oldBubble && sameBubble(oldBubble, b)) {
        if (oldGroup.bubbles[bi] !== oldBubble) allBubblesSame = false
        return oldBubble
      }
      allBubblesSame = false
      return b
    })

    if (allBubblesSame && oldGroup.modelId === g.modelId && sameArray(oldGroup.messageIds, g.messageIds)) {
      if (prev[gi] !== oldGroup) allGroupsSame = false
      return oldGroup
    }
    allGroupsSame = false
    return { ...g, bubbles }
  })
  return allGroupsSame ? prev : out
}
