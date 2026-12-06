#!/usr/bin/env node
/**
 * Windows 下生产代码启动子进程必须显式带 `CREATE_NO_WINDOW` (`0x08000000`)。
 *
 * Meridian 是 GUI 进程（`windows_subsystem = "windows"`，没有父控制台）。在 Windows 上
 * 调用 `Command::new(...)` 或 Win32 `CreateProcess*` 启动控制台程序（`docker`、`pwsh`、
 * `powershell`、`cmd`、`git` 等）时，如果不带 `CREATE_NO_WINDOW`，系统会自动分配一个
 * 可见的控制台窗口并一闪而过——2026-12 启动期 `docker.exe`、删对话 `containers.close`、
 * 沙箱内 `run_command`（PowerShell 等）与看板 `lark-cli` 告警均因此频繁闪窗。
 *
 * 检查范围：shell (`src-tauri/src`)、core、sandbox-windows、sandbox-types、meridiand 的
 * 生产代码。测试代码（`#[cfg(test)]`、`#[test]`/`#[tokio::test]`、测试模块文件）与仅在
 * 非 Windows 平台编译的代码（如 `#[cfg(target_os = "linux")]`、`#[cfg(unix)]`、
 * `#[cfg(not(target_os = "windows"))]`）跳过。
 *
 * 确需弹出可见终端的极少数场景，在调用点同一行或紧邻上方注释块写
 * `// windows-console-allowed: <理由>` 显式豁免。
 *
 * 用法：node scripts/check-windows-no-window.mjs [--staged]
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import { stagedSnapshot } from './staged-snapshot.mjs'
import { blank, functions, lineOf, matching } from './transaction-graph-lib.mjs'

export const CRATES = [
  { name: 'shell', dir: 'src-tauri/src' },
  { name: 'core', dir: 'src-tauri/crates/core/src' },
  { name: 'sandbox-windows', dir: 'src-tauri/crates/sandbox-windows/src' },
  { name: 'sandbox-types', dir: 'src-tauri/crates/sandbox-types/src' },
  { name: 'meridiand', dir: 'src-tauri/crates/meridiand/src' },
]

const COMMAND_NEW_RE = /\bCommand::new\s*\(/g
const CREATE_PROCESS_RE = /\bCreateProcess(?:AsUser|WithLogon|WithToken)?[AW]\s*\(/g
const NO_WINDOW_FLAG_RE = /\bCREATE_NO_WINDOW\b|\b0x0*800_?0000\b/i
const CREATION_FLAGS_CALL_RE = /\.creation_flags\s*\(/g
const ALLOW_COMMENT_RE = /\/\/\s*windows-console-allowed\s*:\s*\S/

function modulePath(crateDir, file) {
  const parts = relative(crateDir, file).split(/[\\/]/)
  const last = parts.pop().replace(/\.rs$/, '')
  if (last !== 'mod' && last !== 'lib' && last !== 'main') parts.push(last)
  return parts
}

/** 顶层逗号拆分（忽略嵌套括号内逗号）。 */
function splitTopLevel(expr) {
  const parts = []
  let depth = 0
  let start = 0
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]
    if (ch === '(') depth++
    else if (ch === ')') depth--
    else if (ch === ',' && depth === 0) {
      const piece = expr.slice(start, i).trim()
      if (piece) parts.push(piece)
      start = i + 1
    }
  }
  const tail = expr.slice(start).trim()
  if (tail) parts.push(tail)
  return parts
}

/**
 * 三值求值 Rust `#[cfg(...)]` 在 Windows 目标上是否可能编译：
 *   - `true`: 在 Windows 上一定成立
 *   - `false`: 在 Windows 上一定不成立（仅非 Windows 平台）
 *   - `null`: 依赖 feature/test 等其他条件，无法排除 Windows
 */
export function canCompileOnWindows(rawExpr) {
  const expr = rawExpr.replace(/\s+/g, ' ').trim()
  if (!expr) return null

  const call = /^(all|any|not)\s*\((.*)\)$/.exec(expr)
  if (call) {
    const [, op, inner] = call
    const args = splitTopLevel(inner).map(canCompileOnWindows)
    if (op === 'not') {
      if (args.length !== 1 || args[0] === null) return null
      return !args[0]
    }
    if (op === 'all') {
      if (args.includes(false)) return false
      if (args.every((v) => v === true)) return true
      return null
    }
    if (op === 'any') {
      if (args.includes(true)) return true
      if (args.length > 0 && args.every((v) => v === false)) return false
      return null
    }
  }

  if (expr === 'windows') return true
  if (expr === 'unix') return false

  const targetOs = /^target_os\s*=\s*"([^"]+)"$/.exec(expr)
  if (targetOs) return targetOs[1] === 'windows'

  const targetFamily = /^target_family\s*=\s*"([^"]+)"$/.exec(expr)
  if (targetFamily) return targetFamily[1] === 'windows'

  return null
}

/** 从 `raw` 提取 `#[cfg(...)]` 属性（在 `raw` 上扫描，保留字符串里的 OS 名称）。 */
function cfgAttributes(raw, blanked) {
  const attrs = []
  const re = /#\s*\[\s*cfg\s*\(/g
  let m
  while ((m = re.exec(blanked))) {
    const openParen = m.index + m[0].length - 1
    const closeParen = matching(blanked, openParen)
    if (closeParen < 0) continue
    const closeBracket = blanked.indexOf(']', closeParen + 1)
    if (closeBracket < 0) continue
    const expr = raw.slice(openParen + 1, closeParen)
    attrs.push({ start: m.index, end: closeBracket + 1, expr })
  }
  return attrs
}

/** 找出一个 `#[cfg(...)]` 覆盖的后续项/语句区间 `[attrStart, itemEnd]`。 */
function cfgItemEnd(text, afterAttr) {
  let i = afterAttr
  const n = text.length
  const skipWs = () => {
    while (i < n && /\s/.test(text[i])) i++
  }

  // 跳过紧随其后的其他属性 `#[...]`
  while (true) {
    skipWs()
    if (text[i] === '#' && text[i + 1] === '[') {
      const close = matching(text, i + 1)
      if (close < 0) return -1
      i = close + 1
      continue
    }
    break
  }

  let parenDepth = 0
  let bracketDepth = 0
  while (i < n) {
    const ch = text[i]
    if (ch === '(') parenDepth++
    else if (ch === ')') {
      if (parenDepth === 0) return i
      parenDepth--
    } else if (ch === '[') bracketDepth++
    else if (ch === ']') {
      if (bracketDepth === 0) return i
      bracketDepth--
    } else if (parenDepth === 0 && bracketDepth === 0) {
      if (ch === ';') return i + 1
      if (ch === '{') {
        const close = matching(text, i)
        if (close < 0) return -1
        i = close + 1
        skipWs()
        // `if ... { ... } else { ... }` / `else if ...`
        if (/^else\b/.test(text.slice(i, i + 5))) {
          i += 4
          continue
        }
        // `let x = { ... };`
        if (text[i] === ';') return i + 1
        return i
      }
      if (ch === '}') return i
    }
    i++
  }
  return n
}

/** 收集文件内所有只在非 Windows 编译的区间。 */
function nonWindowsRanges(raw, text) {
  const ranges = []
  for (const attr of cfgAttributes(raw, text)) {
    if (canCompileOnWindows(attr.expr) !== false) continue
    const end = cfgItemEnd(text, attr.end)
    if (end > attr.end) ranges.push([attr.start, end])
  }
  return ranges
}

/** 收集源码并标记测试模块文件与非 Windows 模块文件。 */
export function loadProcessSources(read, list) {
  const files = []
  for (const krate of CRATES) {
    for (const path of list(krate.dir).filter((p) => p.endsWith('.rs'))) {
      const raw = read(path)
      if (raw == null) continue
      files.push({ path, crate: krate, module: modulePath(krate.dir, path), raw, text: blank(raw) })
    }
  }

  const testFiles = new Set()
  const nonWindowsFiles = new Set()
  for (const f of files) {
    for (const m of f.raw.matchAll(/#\[cfg\(test\)\]\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/g)) {
      testFiles.add(`${f.crate.name}|${[...f.module, m[1]].join('/')}`)
    }
    for (const attr of cfgAttributes(f.raw, f.text)) {
      if (canCompileOnWindows(attr.expr) !== false) continue
      const tail = f.text.slice(attr.end)
      const modDecl = /^\s*(?:#\[[^\]]*\]\s*)*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/.exec(tail)
      if (modDecl) {
        nonWindowsFiles.add(`${f.crate.name}|${[...f.module, modDecl[1]].join('/')}`)
      }
    }
  }

  for (const f of files) {
    const key = `${f.crate.name}|${f.module.join('/')}`
    f.wholeTest = testFiles.has(key)
    f.nonWindowsOnly = nonWindowsFiles.has(key)
  }
  return files
}

/** 同行或紧邻上方注释块是否写了 `// windows-console-allowed: <理由>`。 */
function hasExplicitAllowance(raw, offset) {
  const lines = raw.split('\n')
  const idx = lineOf(raw, offset) - 1
  if (ALLOW_COMMENT_RE.test(lines[idx] ?? '')) return true
  for (let i = idx - 1; i >= 0; i--) {
    const trimmed = lines[i].trim()
    if (!trimmed) break
    if (trimmed.startsWith('//') || trimmed.startsWith('#[')) {
      if (ALLOW_COMMENT_RE.test(trimmed)) return true
      continue
    }
    break
  }
  return false
}

/** 函数体里是否存在携带 `CREATE_NO_WINDOW` / `0x08000000` 的 `.creation_flags(...)` 调用。 */
function hasNoWindowCreationFlags(fnBody) {
  CREATION_FLAGS_CALL_RE.lastIndex = 0
  let m
  while ((m = CREATION_FLAGS_CALL_RE.exec(fnBody))) {
    const open = m.index + m[0].length - 1
    const close = matching(fnBody, open)
    if (close < 0) continue
    const arg = fnBody.slice(open + 1, close)
    if (NO_WINDOW_FLAG_RE.test(arg)) return true
  }
  return false
}

export function noWindowProblems(files) {
  const problems = []
  for (const file of files) {
    if (file.wholeTest || file.nonWindowsOnly) continue
    const fns = functions(file.text)
    const skipRanges = nonWindowsRanges(file.raw, file.text)
    const inSkippedRange = (pos) => skipRanges.some(([a, b]) => pos >= a && pos < b)
    const ownerFnOf = (pos) => {
      let owner = null
      for (const fn of fns) {
        if (fn.body[0] < pos && pos < fn.body[1] && (!owner || fn.body[0] > owner.body[0])) owner = fn
      }
      return owner
    }

    for (const m of file.text.matchAll(COMMAND_NEW_RE)) {
      if (inSkippedRange(m.index)) continue
      const owner = ownerFnOf(m.index)
      if (owner && owner.test) continue
      if (hasExplicitAllowance(file.raw, m.index)) continue
      const scope = owner ? file.text.slice(owner.body[0], owner.body[1] + 1) : file.text
      if (!hasNoWindowCreationFlags(scope)) {
        problems.push(
          `${file.path}:${lineOf(file.text, m.index)}: Windows 子进程 Command::new 缺少 CREATE_NO_WINDOW (creation_flags(0x08000000))`,
        )
      }
    }

    for (const m of file.text.matchAll(CREATE_PROCESS_RE)) {
      if (inSkippedRange(m.index)) continue
      const owner = ownerFnOf(m.index)
      if (owner && owner.test) continue
      if (hasExplicitAllowance(file.raw, m.index)) continue
      const scope = owner ? file.text.slice(owner.body[0], owner.body[1] + 1) : file.text
      if (!NO_WINDOW_FLAG_RE.test(scope)) {
        problems.push(
          `${file.path}:${lineOf(file.text, m.index)}: Win32 ${m[0].slice(0, -1).trim()} 缺少 CREATE_NO_WINDOW (0x08000000)`,
        )
      }
    }
  }
  return problems
}

function main() {
  const root = join(fileURLToPath(import.meta.url), '..', '..')
  let read
  let list
  if (process.argv.includes('--staged')) {
    ;({ read, list } = stagedSnapshot(root))
  } else {
    read = (p) => (existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : null)
    list = (dir) => {
      const out = []
      const walk = (d) => {
        for (const name of readdirSync(join(root, d))) {
          const p = `${d}/${name}`
          if (statSync(join(root, p)).isDirectory()) walk(p)
          else out.push(p)
        }
      }
      if (existsSync(join(root, dir))) walk(dir)
      return out
    }
  }

  const files = loadProcessSources(read, list)
  if (!files.some((f) => f.crate.name === 'core') || !files.some((f) => f.crate.name === 'sandbox-windows')) {
    console.error('✗ 没读到 meridian-core / sandbox-windows 的源码：子模块没初始化，还是路径变了？')
    process.exit(1)
  }

  const problems = noWindowProblems(files)
  if (problems.length) {
    console.error(`✗ ${problems.length} 处 Windows 子进程启动未设置 CREATE_NO_WINDOW，运行时会弹出并闪烁终端窗口：`)
    for (const p of problems) console.error(`  ${p}`)
    process.exit(1)
  }
  console.log('✓ Windows 生产代码里的子进程启动均已设置 CREATE_NO_WINDOW')
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main()
