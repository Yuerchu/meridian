import type { TSESLint } from "@typescript-eslint/utils";
import type { Config as StylelintConfig } from "stylelint";
import eslintPlugin, { appRules } from "./eslint/index.ts";
import stylelintPlugins, { appCssRules } from "./stylelint/index.ts";

export { appCssRules, appRules, eslintPlugin, stylelintPlugins };

export interface AppStylelintOptions {
  /** 业务项目的 CSS 类名前缀（不含末尾短横线，例如 `"m"`）。省略时关闭 `ui/css-class-naming`。 */
  prefix?: string;
  /** 定义设计 token 的 CSS 文件路径列表（相对项目根目录），例如组件库的 `tokens.css` 与项目自有 token 文件。 */
  tokenFiles?: string[];
  /** 额外放行的外部或运行时 CSS 变量名或前缀通配（例如 `"--safe-top"`、`"--ime-*"`）。 */
  external?: string[];
  /** 额外忽略的路径 glob；默认已忽略 `node_modules`、`dist`、`.next` 与同步目录 `yuerchu-ui`。 */
  ignoreFiles?: string[];
  /** 覆盖或追加单条 Stylelint 规则。 */
  rules?: StylelintConfig["rules"];
  /** 追加自定义 overrides。 */
  overrides?: StylelintConfig["overrides"];
}

export interface AppEslintOptions {
  /** 要检查的文件 glob，默认检查 `src` 目录下的全部 `.ts` / `.tsx` 文件。 */
  files?: string[];
  /** 额外忽略的文件 glob，默认忽略 `yuerchu-ui` 同步目录。 */
  ignores?: string[];
  /** 覆盖或追加单条 ESLint 规则。 */
  rules?: Record<string, TSESLint.Linter.RuleEntry>;
}

const DEFAULT_STYLELINT_IGNORES = ["**/node_modules/**", "**/dist/**", "**/.next/**", "**/yuerchu-ui/**"];
const DEFAULT_ESLINT_FILES = ["src/**/*.{ts,tsx}"];
const DEFAULT_ESLINT_IGNORES = ["**/yuerchu-ui/**"];

/**
 * 为接入 Yuerchu UI 的业务项目生成 Stylelint 配置。
 * 默认开启全部业务侧 `ui/css-*` 规则（含 `ui/css-scrollbar-gutter`）及带原因单行豁免检查。
 */
export function createAppStylelintConfig(options: AppStylelintOptions = {}): StylelintConfig {
  const { prefix, tokenFiles, external, ignoreFiles = [], rules = {}, overrides } = options;

  const baseRules: Record<string, unknown> = {
    "block-no-empty": true,
    "declaration-block-no-duplicate-custom-properties": true,
    "declaration-block-no-duplicate-properties": true,
    ...appCssRules,
    "ui/css-class-naming": prefix ? [true, { prefix }] : null,
  };

  if (tokenFiles || external) {
    baseRules["ui/css-known-token"] = [
      true,
      {
        ...(tokenFiles ? { tokenFiles } : {}),
        ...(external ? { external } : {}),
      },
    ];
  }

  return {
    plugins: stylelintPlugins,
    reportDescriptionlessDisables: true,
    reportNeedlessDisables: true,
    reportInvalidScopeDisables: true,
    ignoreFiles: [...DEFAULT_STYLELINT_IGNORES, ...ignoreFiles],
    rules: {
      ...baseRules,
      ...rules,
    } as StylelintConfig["rules"],
    ...(overrides ? { overrides } : {}),
  };
}

/**
 * 为接入 Yuerchu UI 的业务项目生成 ESLint Flat Config 片段。
 * 默认开启全部业务侧 `appRules`（表单标签、图标按钮名称、原生控件替代、密码与缩放无障碍约束等）。
 */
export function createAppEslintConfig(options: AppEslintOptions = {}) {
  const { files = DEFAULT_ESLINT_FILES, ignores = [], rules = {} } = options;
  return {
    name: "@yuerchu/lint/app",
    files,
    ignores: [...DEFAULT_ESLINT_IGNORES, ...ignores],
    plugins: {
      ui: eslintPlugin,
    },
    rules: {
      ...appRules,
      ...rules,
    },
  };
}
