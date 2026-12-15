#!/usr/bin/env node
/**
 * Bidirectional & per-platform IPC command surface gate.
 *
 * Single source of truth: `src-tauri/src/command_table.rs`.
 *
 * Enforces:
 * 1. Generated `src/lib/ipc-surface.generated.ts` is fresh and records each
 *    command's exact compiled platform surface (`all` | `desktop_and_remote` |
 *    `desktop_only` | `android_only`).
 * 2. Frontend -> Backend:
 *    - Raw `invoke('...')` calls only live in `src/api.ts`, `src/main.tsx`,
 *      `src/splash.ts`, `src/lib/transport.ts`, dev fixtures, or tests.
 *    - Every command invoked by the frontend MUST be registered in `command_table.rs`.
 * 3. Backend -> Frontend (strict ratchet):
 *    - Every command registered in `command_table.rs` MUST be invoked by the
 *      frontend, except explicit entries in `RESERVED_BACKEND_ONLY_COMMANDS`.
 *    - Every `api.<ns>.<method>` in `src/api.ts` MUST be referenced in
 *      non-test production `src/` code, except explicit entries in
 *      `RESERVED_UNUSED_API_COMMANDS`.
 *    - Both ratchets are strict: adding an unreferenced command fails, AND
 *      leaving an entry in the ratchet once wired/removed also fails.
 * 4. Standalone Android safety:
 *    - Always-mounted Android frontend modules MUST NOT invoke any command
 *      gated `#[cfg(not(target_os = "android"))]` (`desktop_only` or
 *      `desktop_and_remote`).
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stagedSnapshot } from './staged-snapshot.mjs'

const GENERATED_FILE = 'src/lib/ipc-surface.generated.ts'
const COMMAND_TABLE_FILE = 'src-tauri/src/command_table.rs'
const API_FILE = 'src/api.ts'
const DIRECT_INVOKE_FILES = new Set(['src/api.ts', 'src/main.tsx', 'src/splash.ts'])

/**
 * Desktop-only commands whose backend implementation exists ahead of their UI.
 * Ratchet: only shrink this list; never add new unreferenced backend commands.
 */
export const RESERVED_BACKEND_ONLY_COMMANDS = new Set([
  'create_notification_webhook',
  'delete_notification_webhook',
  'get_notify_config',
  'list_notification_webhooks',
  'set_notify_config',
  'test_notification_webhook',
  'update_notification_webhook',
])

/**
 * Pre-existing `api.ts` methods with zero non-test callers today.
 * Split by Android relevance (Category A: cross-platform; Category B: desktop-only).
 * Ratchet: only shrink this list; once a command gains a UI caller or is removed,
 * drop it from here.
 */
export const RESERVED_UNUSED_API_COMMANDS = new Set([
  // Category A — cross-platform (kept on Android + Desktop)
  'delete_secret',
  'get_media_generation',
  'get_remote_agent_session',
  'get_secret',
  'list_live_remote_agent_sessions',
  'list_log_files',
  'read_message_context_item',
  'set_log_level',
  'close_remote_agent_session',
  // Category B — desktop-only (compiled out on Android; available via remote host)
  'get_journal_blame',
  'get_workspace_git_diff',
  'get_workspace_root',
  'list_journal_versions',
  'list_live_acp_sessions',
  'list_workspace_entries',
  'read_journal_version',
  'read_workspace_file',
])

/**
 * Frontend modules that mount unconditionally on Standalone Android and must
 * never invoke a command compiled out on Android (`desktop_only` / `desktop_and_remote`).
 */
export const STANDALONE_ANDROID_ALWAYS_MOUNTED_FILES = [
  'src/hooks/use-global-event-listener.ts',
  'src/hooks/use-background-tasks.ts',
  'src/components/settings/permissions-settings.tsx',
  'src/components/settings/general-settings.tsx',
  'src/components/settings/android-file-access.tsx',
]

/**
 * Parse every command registered inside `with_all_commands!` (ignoring `#[cfg(test)]`).
 * Returns `Map<commandName, { name, kind, module, surface, androidCompiled }>`.
 */
export function parseCommandTable(source) {
  const productionPart = source.split('#[cfg(test)]')[0] ?? source
  const lines = productionPart.split(/\r?\n/)
  const commands = new Map()
  let pendingCfg = []

  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('//')) {
      continue
    }
    if (trimmed.startsWith('#[cfg(')) {
      pendingCfg.push(trimmed)
      continue
    }
    const match = trimmed.match(/^(async|sync|local)\s+([a-z0-9_:]+)\s*=>\s*([a-z][a-z0-9_]*)\s*\(/)
    if (match) {
      const [, kind, modulePath, name] = match
      const notAndroid = pendingCfg.some((c) => /cfg\(\s*not\(\s*target_os\s*=\s*"android"\s*\)\s*\)/.test(c))
      const onlyAndroid = pendingCfg.some((c) => /cfg\(\s*target_os\s*=\s*"android"\s*\)/.test(c))
      let surface = 'all'
      if (onlyAndroid) {
        surface = 'android_only'
      } else if (notAndroid) {
        surface = kind === 'local' ? 'desktop_only' : 'desktop_and_remote'
      }
      commands.set(name, {
        name,
        kind,
        module: modulePath,
        surface,
        androidCompiled: !notAndroid,
      })
      pendingCfg = []
      continue
    }
    // Reset stale cfg if we hit a non-attribute, non-command structural line.
    if (!trimmed.startsWith('#[')) {
      pendingCfg = []
    }
  }
  return commands
}

/**
 * Parse every `api.<ns>.<method> -> invoke('cmd')` mapping from `src/api.ts`.
 */
export function parseApiMethods(apiSource) {
  const methods = []
  let ns = null
  const lines = apiSource.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const mNs = lines[i].match(/^  ([a-zA-Z0-9_]+):\s*\{\s*$/)
    if (mNs) {
      ns = mNs[1]
      continue
    }
    if (/^  \},?\s*$/.test(lines[i])) {
      ns = null
      continue
    }
    if (!ns) continue
    const mMethod = lines[i].match(/^    ([a-zA-Z0-9_]+):\s*/)
    if (!mMethod) continue
    const windowText = lines.slice(i, i + 6).join(' ')
    const mCmd = windowText.match(/\binvoke(?:<[\s\S]*?>)?\(\s*'([a-z0-9_]+)'/)
    if (mCmd) {
      methods.push({ ns, method: mMethod[1], command: mCmd[1] })
    }
  }
  return methods
}

export function extractDirectInvokeNames(source) {
  const names = []
  for (const m of source.matchAll(/\binvoke(?:<[^()\n]*>)?\(\s*'([a-z][a-z0-9_]*)'/g)) {
    names.push(m[1])
  }
  return names
}

export function renderIpcSurfaceTs(commands) {
  const sorted = [...commands.values()].sort((a, b) => a.name.localeCompare(b.name))
  const androidStandalone = sorted.filter((c) => c.androidCompiled).map((c) => c.name)
  const lines = [
    '// GENERATED FILE — DO NOT EDIT BY HAND.',
    '// Source: src-tauri/src/command_table.rs via scripts/check-ipc-surface.mjs',
    '',
    "export type IpcCommandSurface = 'all' | 'desktop_and_remote' | 'desktop_only' | 'android_only'",
    '',
    'export const IPC_COMMAND_SURFACE: Record<string, IpcCommandSurface> = {',
    ...sorted.map((c) => `  ${c.name}: '${c.surface}',`),
    '}',
    '',
    'export const IPC_ANDROID_STANDALONE_COMMANDS: ReadonlySet<string> = new Set([',
    ...androidStandalone.map((name) => `  '${name}',`),
    '])',
    '',
  ]
  return lines.join('\n')
}

function collectSrcFiles(root, snapshot) {
  if (snapshot) {
    return snapshot.list('src').filter((p) => /\.(ts|tsx)$/.test(p))
  }
  const out = []
  const walk = (dir, relBase) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        walk(full, rel)
      } else if (/\.(ts|tsx)$/.test(entry.name)) {
        out.push(rel)
      }
    }
  }
  walk(join(root, 'src'), 'src')
  return out
}

export function checkIpcSurface({
  commandTableSource,
  apiSource,
  generatedSource,
  srcFiles,
  reservedBackendOnly = RESERVED_BACKEND_ONLY_COMMANDS,
  reservedUnusedApi = RESERVED_UNUSED_API_COMMANDS,
  alwaysMountedAndroidFiles = STANDALONE_ANDROID_ALWAYS_MOUNTED_FILES,
}) {
  const violations = []
  const commands = parseCommandTable(commandTableSource)
  if (commands.size < 100) {
    violations.push(`${COMMAND_TABLE_FILE}: parsed only ${commands.size} commands; parser may be broken`)
    return { violations, commands, expectedGenerated: '' }
  }

  const expectedGenerated = renderIpcSurfaceTs(commands)
  if (generatedSource !== expectedGenerated) {
    violations.push(`${GENERATED_FILE}: out of date with ${COMMAND_TABLE_FILE}; run \`pnpm ipc-surface:generate\``)
  }

  const apiMethods = parseApiMethods(apiSource)
  const apiMethodMap = new Map(apiMethods.map((m) => [`${m.ns}.${m.method}`, m.command]))
  const frontendCommands = new Set(apiMethods.map((m) => m.command))

  // Check direct invoke('...') usage across non-test, non-dev production files.
  for (const [relPath, content] of srcFiles.entries()) {
    const isTest = /\.test\.tsx?$/.test(relPath)
    const isDev = relPath.startsWith('src/dev/')
    const isTransport = relPath === 'src/lib/transport.ts'
    if (isTest || isDev || isTransport) continue

    const directInvokes = extractDirectInvokeNames(content)
    if (DIRECT_INVOKE_FILES.has(relPath)) {
      for (const cmd of directInvokes) {
        frontendCommands.add(cmd)
      }
    } else if (directInvokes.length > 0) {
      violations.push(
        `${relPath}: raw invoke(${directInvokes.map((c) => `'${c}'`).join(', ')}) outside src/api.ts is forbidden`,
      )
    }
  }

  // 1. Frontend -> Backend: every invoked command must exist in command_table.rs.
  for (const cmd of [...frontendCommands].sort()) {
    if (!commands.has(cmd)) {
      violations.push(`${API_FILE}: invokes \`${cmd}\`, which is not registered in ${COMMAND_TABLE_FILE}`)
    }
  }

  // 2. Backend -> Frontend: every command_table.rs entry must be invoked (or in strict ratchet).
  const backendOnlyActual = [...commands.keys()].filter((cmd) => !frontendCommands.has(cmd)).sort()
  for (const cmd of backendOnlyActual) {
    if (!reservedBackendOnly.has(cmd)) {
      violations.push(`${COMMAND_TABLE_FILE}: command \`${cmd}\` is compiled in backend but never invoked by frontend`)
    }
  }
  for (const reserved of [...reservedBackendOnly].sort()) {
    if (!commands.has(reserved) || frontendCommands.has(reserved)) {
      violations.push(
        `scripts/check-ipc-surface.mjs: stale RESERVED_BACKEND_ONLY_COMMANDS entry \`${reserved}\` (now wired or removed)`,
      )
    }
  }

  // 3. Unused api.<ns>.<method> ratchet: every method in api.ts must be called in non-test src/.
  const prodFiles = [...srcFiles.entries()].filter(
    ([relPath]) => !/\.test\.tsx?$/.test(relPath) && !relPath.startsWith('src/dev/') && relPath !== API_FILE,
  )
  const unusedApiActual = new Set()
  for (const { ns, method, command } of apiMethods) {
    const re = new RegExp(`\\bapi\\s*\\.\\s*${ns}\\s*\\.\\s*${method}\\b`)
    const used = prodFiles.some(([, content]) => re.test(content))
    if (!used) {
      unusedApiActual.add(command)
      if (!reservedUnusedApi.has(command)) {
        violations.push(
          `${API_FILE}: \`api.${ns}.${method}\` (\`${command}\`) has no production caller in src/; wire it or remove dead IPC`,
        )
      }
    }
  }
  for (const reserved of [...reservedUnusedApi].sort()) {
    if (!unusedApiActual.has(reserved)) {
      violations.push(
        `scripts/check-ipc-surface.mjs: stale RESERVED_UNUSED_API_COMMANDS entry \`${reserved}\` (now used or removed)`,
      )
    }
  }

  // 4. Standalone Android always-mounted files cannot call desktop-only / desktop_and_remote commands.
  for (const relPath of alwaysMountedAndroidFiles) {
    const content = srcFiles.get(relPath)
    if (content == null) {
      violations.push(`${relPath}: missing file listed in STANDALONE_ANDROID_ALWAYS_MOUNTED_FILES`)
      continue
    }
    for (const m of content.matchAll(/\bapi\s*\.\s*([a-zA-Z0-9_]+)\s*\.\s*([a-zA-Z0-9_]+)\s*\(/g)) {
      const key = `${m[1]}.${m[2]}`
      const cmd = apiMethodMap.get(key)
      if (!cmd) continue
      const info = commands.get(cmd)
      if (info && !info.androidCompiled) {
        violations.push(
          `${relPath}: calls \`api.${key}\` -> \`${cmd}\` (${info.surface}), which is compiled out on Standalone Android`,
        )
      }
    }
  }

  return { violations, commands, expectedGenerated }
}

export function runIpcSurfaceCheck({ root, write = false, check = false, staged = false } = {}) {
  const snapshot = staged ? stagedSnapshot(root) : null
  const readAt = (rel) => {
    if (snapshot) return snapshot.read(rel)
    const full = join(root, rel)
    return existsSync(full) ? readFileSync(full, 'utf8') : null
  }

  const commandTableSource = readAt(COMMAND_TABLE_FILE)
  const apiSource = readAt(API_FILE)
  if (commandTableSource == null || apiSource == null) {
    throw new Error(`Missing ${COMMAND_TABLE_FILE} or ${API_FILE}`)
  }

  const files = collectSrcFiles(root, snapshot)
  const srcFiles = new Map()
  for (const rel of files) {
    const text = readAt(rel)
    if (text != null) srcFiles.set(rel, text)
  }

  const generatedSource = readAt(GENERATED_FILE) ?? ''
  if (write) {
    const commands = parseCommandTable(commandTableSource)
    const rendered = renderIpcSurfaceTs(commands)
    writeFileSync(join(root, GENERATED_FILE), rendered, 'utf8')
    const androidCount = [...commands.values()].filter((c) => c.androidCompiled).length
    console.log(`generated ${GENERATED_FILE} (${commands.size} commands, ${androidCount} on standalone Android)`)
    return { violations: [], commands }
  }

  const result = checkIpcSurface({
    commandTableSource,
    apiSource,
    generatedSource,
    srcFiles,
  })
  if (result.violations.length > 0 && check) {
    throw new Error(`IPC surface gate failed:\n- ${result.violations.join('\n- ')}`)
  }
  return result
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isMain) {
  const args = new Set(process.argv.slice(2))
  const write = args.has('--write')
  const staged = args.has('--staged')
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
  try {
    const res = runIpcSurfaceCheck({ root, write, check: !write, staged })
    if (!write) {
      const androidCount = [...res.commands.values()].filter((c) => c.androidCompiled).length
      console.log(
        `✓ IPC 双向与分平台门禁通过（${staged ? '暂存区' : '工作树'}）：${res.commands.size} 条命令（Android 独立端 ${androidCount} 条）`,
      )
    }
  } catch (err) {
    console.error(String(err instanceof Error ? err.message : err))
    process.exit(1)
  }
}
