import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

export interface KnownTokenOptions extends Record<string, unknown> {
  /** 定义设计 token 的 CSS 文件路径列表（相对当前工作目录）；省略时读取组件库内置的 tokens.css。 */
  tokenFiles?: string[];
  /** 额外放行的外部 CSS 变量名或前缀通配（如 `"--safe-top"`、`"--bubble-*"`）。 */
  external?: string[];
}

const DEFAULT_TOKEN_FILE = fileURLToPath(new URL("../../../../ui/src/styles/tokens.css", import.meta.url));

/** 按文件绝对路径 + mtime 缓存已解析的 token 集合 */
const fileCache = new Map<string, { mtimeMs: number; names: Set<string> }>();

function readTokensFromFile(filePath: string): Set<string> {
  const mtimeMs = statSync(filePath).mtimeMs;
  const cached = fileCache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs) return cached.names;
  const names = new Set(Array.from(readFileSync(filePath, "utf8").matchAll(/(--[\w-]+)\s*:/g), (m) => m[1]!));
  fileCache.set(filePath, { mtimeMs, names });
  return names;
}

function loadTokens(tokenFiles?: string[]): Set<string> {
  if (!tokenFiles) {
    return existsSync(DEFAULT_TOKEN_FILE) ? readTokensFromFile(DEFAULT_TOKEN_FILE) : new Set();
  }
  const combined = new Set<string>();
  for (const file of tokenFiles) {
    const resolved = path.resolve(process.cwd(), file);
    for (const name of readTokensFromFile(resolved)) combined.add(name);
  }
  return combined;
}

/** 不在 tokens.css 里、但确实存在的变量。新增时写明由谁提供 */
const EXTERNAL = new Set([
  // React Aria 在运行时写到元素上
  "--trigger-width",
  "--trigger-anchor-point",
  "--visual-viewport-height",
  "--disclosure-panel-height",
  "--table-row-level",
  // frimousse 的虚拟网格把实际导航列数写到 List，用同一列数布置表情格
  "--frimousse-list-columns",
  // Shiki 双主题高亮写在每个 token 的 style 上
  "--shiki-light",
  "--shiki-dark",
  // Button / TextField / Select 按尺寸设置，组合字段（NumberField、ComboBox…）从外层继承
  "--icon-size",
]);

function matchesExternal(name: string, patterns?: string[]): boolean {
  if (!patterns || patterns.length === 0) return false;
  for (const pattern of patterns) {
    if (pattern.endsWith("*")) {
      if (name.startsWith(pattern.slice(0, -1))) return true;
    } else if (name === pattern) {
      return true;
    }
  }
  return false;
}

export default defineCssRule<KnownTokenOptions>(
  {
    id: "ui/css-known-token",
    description: "引用的变量必须存在（支持配置 tokenFiles 与 external）。",
    message:
      "这个变量在 tokens.css 里没有定义，也不是本文件声明的组件层变量（--ui-*）。拼错或不存在的变量会让整条声明失效，浏览器不报错。先在 tokens.css 里找对应的 token（例如标题用 --text-title-3 / --text-headline）。",
    design: `${DESIGN} §4.1`,
    since: "0.1.0",
  },
  (root, report, options) => {
    const known = loadTokens(options.tokenFiles);
    const local = new Set<string>();
    root.walkDecls((decl) => {
      if (decl.prop.startsWith("--")) local.add(decl.prop);
    });
    root.walkDecls((decl) => {
      for (const m of decl.value.matchAll(/var\(\s*(--[\w-]+)/g)) {
        const name = m[1]!;
        if (name.startsWith("--ui-") || local.has(name) || known.has(name) || EXTERNAL.has(name) || matchesExternal(name, options.external)) {
          continue;
        }
        report(decl, `发现：${name}`, name);
      }
    });
  },
  {
    tokenFiles: [(v: unknown) => typeof v === "string" && v.length > 0],
    external: [(v: unknown) => typeof v === "string" && v.startsWith("--")],
  },
);
