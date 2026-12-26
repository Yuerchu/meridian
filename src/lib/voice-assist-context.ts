export interface VoiceAssistDesktopWindow {
  hwnd: string
  process: string
  title: string
  minimized: boolean
  bounds?: string
}

export interface VoiceAssistDesktopContext {
  kind: 'desktop'
  executionMode: 'background' | 'foreground' | string | null
  foregroundHwnd: string | null
  foregroundProcess: string | null
  foregroundWindow: VoiceAssistDesktopWindow | null
  openWindows: VoiceAssistDesktopWindow[]
  matchedApps: string[]
  extraLines: string[]
}

export interface VoiceAssistUiNode {
  id?: string
  label: string
  role?: string
  clickable?: boolean
}

export interface VoiceAssistScreenContext {
  kind: 'screen'
  foregroundPackage: string | null
  matchedApps: string[]
  uiNodes: VoiceAssistUiNode[]
  uiTreeTruncated: boolean
  uiTreeRaw: string | null
  extraLines: string[]
}

export type VoiceAssistContext = VoiceAssistDesktopContext | VoiceAssistScreenContext

export interface ParsedVoiceAssistMessage {
  utterance: string
  context: VoiceAssistContext | null
}

const CONTEXT_TAG_RE = /<(voice_assist_desktop_context|voice_assist_screen_context)\b([^>]*)>([\s\S]*?)<\/\1>/

const ATTR_RE = /([a-zA-Z0-9_-]+)="([^"]*)"/g

const FOREGROUND_WINDOW_RE = /^唤起时前景窗口：hwnd=(\S+)\s*\|\s*进程=([^|]+?)\s*\|\s*标题=(.+?)\s*\|\s*位置=(.+)$/

const OPEN_WINDOW_RE = /^-\s*hwnd=(\S+)\s*\|\s*([^|]+?)\s*\|\s*(.+?)(?:\s+\[已最小化\])?$/

const MATCHED_APPS_RE = /^与指令匹配的已安装应用(?:（[^）]*）)?：(.+)$/

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  for (const match of raw.matchAll(ATTR_RE)) {
    attrs[match[1]] = match[2]
  }
  return attrs
}

/** Decode a Rust `{:?}` quoted string literal without failing on odd escapes. */
function unquoteTitle(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (typeof parsed === 'string') return parsed
    } catch {
      return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\')
    }
  }
  return trimmed
}

function splitMatchedApps(raw: string): string[] {
  const sep = raw.includes('、') ? '、' : ','
  return raw
    .split(sep)
    .map((item) => item.trim())
    .filter(Boolean)
}

function isGuidanceLine(line: string): boolean {
  return line.startsWith('你正以 Windows 桌面全局语音助手') || line.startsWith('你正以 Android 系统默认语音助手')
}

function parseDesktopContext(attrs: Record<string, string>, inner: string): VoiceAssistDesktopContext {
  const lines = inner
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)

  let foregroundWindow: VoiceAssistDesktopWindow | null = null
  const openWindows: VoiceAssistDesktopWindow[] = []
  const matchedApps: string[] = []
  const extraLines: string[] = []
  let inWindowsSection = false

  for (const line of lines) {
    if (isGuidanceLine(line)) continue

    const fgMatch = FOREGROUND_WINDOW_RE.exec(line)
    if (fgMatch) {
      inWindowsSection = false
      foregroundWindow = {
        hwnd: fgMatch[1],
        process: fgMatch[2].trim(),
        title: unquoteTitle(fgMatch[3]),
        minimized: false,
        bounds: fgMatch[4].trim(),
      }
      continue
    }

    if (line === '当前已打开窗口：') {
      inWindowsSection = true
      continue
    }

    const appsMatch = MATCHED_APPS_RE.exec(line)
    if (appsMatch) {
      inWindowsSection = false
      matchedApps.push(...splitMatchedApps(appsMatch[1]))
      continue
    }

    if (inWindowsSection && line.startsWith('-')) {
      const minimized = line.endsWith('[已最小化]')
      const winMatch = OPEN_WINDOW_RE.exec(line)
      if (winMatch) {
        openWindows.push({
          hwnd: winMatch[1],
          process: winMatch[2].trim(),
          title: unquoteTitle(winMatch[3]),
          minimized,
        })
        continue
      }
    }

    inWindowsSection = false
    extraLines.push(line)
  }

  return {
    kind: 'desktop',
    executionMode: attrs.execution_mode ?? null,
    foregroundHwnd: attrs.foreground_hwnd ?? foregroundWindow?.hwnd ?? null,
    foregroundProcess: attrs.foreground_process ?? foregroundWindow?.process ?? null,
    foregroundWindow,
    openWindows,
    matchedApps,
    extraLines,
  }
}

function toUiNode(entry: unknown): VoiceAssistUiNode | null {
  if (typeof entry !== 'object' || entry === null) return null
  const obj = entry as Record<string, unknown>
  const text = typeof obj.text === 'string' ? obj.text.trim() : ''
  const desc =
    typeof obj.content_desc === 'string'
      ? obj.content_desc.trim()
      : typeof obj.contentDescription === 'string'
        ? obj.contentDescription.trim()
        : ''
  const className =
    typeof obj.class_name === 'string'
      ? obj.class_name.trim()
      : typeof obj.className === 'string'
        ? obj.className.trim()
        : ''
  const shortRole = className ? className.split('.').pop() : undefined
  const label = text || desc || shortRole || ''
  if (!label) return null
  const rawId = obj.id ?? obj.index
  const id = typeof rawId === 'number' || typeof rawId === 'string' ? String(rawId) : undefined
  const clickable = typeof obj.clickable === 'boolean' ? obj.clickable : undefined
  return { id, label, role: shortRole && shortRole !== label ? shortRole : undefined, clickable }
}

function parseUiNodesJson(raw: string): { nodes: VoiceAssistUiNode[]; truncated: boolean } | null {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('[')) return null

  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (Array.isArray(parsed)) {
      const nodes = parsed.map(toUiNode).filter((n): n is VoiceAssistUiNode => n !== null)
      return { nodes, truncated: false }
    }
  } catch {
    // Backend caps the AssistStructure JSON at 2000 chars, so valid prefixes
    // frequently end mid-object. Recover every complete element up to the last `}`.
    let cut = trimmed.lastIndexOf('}')
    while (cut > 0) {
      const candidate = `${trimmed.slice(0, cut + 1)}]`
      try {
        const parsed: unknown = JSON.parse(candidate)
        if (Array.isArray(parsed)) {
          const nodes = parsed.map(toUiNode).filter((n): n is VoiceAssistUiNode => n !== null)
          return { nodes, truncated: true }
        }
      } catch {
        // Step back to the previous closing brace.
      }
      cut = trimmed.lastIndexOf('}', cut - 1)
    }
  }
  return null
}

function parseScreenContext(attrs: Record<string, string>, inner: string): VoiceAssistScreenContext {
  const rawLines = inner.split(/\r?\n/)
  const matchedApps: string[] = []
  const extraLines: string[] = []
  const uiTreeLines: string[] = []
  let inUiSection = false

  for (const rawLine of rawLines) {
    const line = rawLine.trim()
    if (!line) continue
    if (isGuidanceLine(line)) continue

    if (line === 'UI 节点摘要：') {
      inUiSection = true
      continue
    }

    const appsMatch = MATCHED_APPS_RE.exec(line)
    if (appsMatch) {
      matchedApps.push(...splitMatchedApps(appsMatch[1]))
      continue
    }

    if (inUiSection) {
      uiTreeLines.push(line)
    } else {
      extraLines.push(line)
    }
  }

  const joinedUi = uiTreeLines.join('\n').trim()
  let uiNodes: VoiceAssistUiNode[] = []
  let uiTreeTruncated = false
  let uiTreeRaw: string | null = null

  if (joinedUi) {
    const parsed = parseUiNodesJson(joinedUi)
    if (parsed) {
      uiNodes = parsed.nodes
      uiTreeTruncated = parsed.truncated
    } else {
      uiTreeRaw = joinedUi
    }
  }

  return {
    kind: 'screen',
    foregroundPackage: attrs.foreground_package?.trim() || null,
    matchedApps,
    uiNodes,
    uiTreeTruncated,
    uiTreeRaw,
    extraLines,
  }
}

/**
 * Split a Voice Assist user message into the clean spoken utterance and its
 * structured screen/desktop context block. Messages without a recognized tag
 * pass through untouched (`context: null`).
 *
 * Strictly a render-time projection: persisted message bytes in SQLite are
 * never mutated so prompt cache prefixes remain byte-identical.
 */
export function parseVoiceAssistMessage(text: string): ParsedVoiceAssistMessage {
  const match = CONTEXT_TAG_RE.exec(text)
  if (!match) {
    return { utterance: text, context: null }
  }

  const tagName = match[1]
  const attrs = parseAttributes(match[2] ?? '')
  const inner = match[3] ?? ''

  const before = text.slice(0, match.index).trimEnd()
  const after = text.slice(match.index + match[0].length).trimStart()
  const utterance = [before, after].filter(Boolean).join('\n\n')

  const context =
    tagName === 'voice_assist_desktop_context' ? parseDesktopContext(attrs, inner) : parseScreenContext(attrs, inner)

  return { utterance, context }
}
