import selectorParser from "postcss-selector-parser";
import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

export interface ClassNamingOptions extends Record<string, unknown> {
  /** 类名前缀（不含末尾短横线），默认 `"ui"`。 */
  prefix?: string;
}

const PREFIX_RE = /^[a-z][a-z0-9-]*$/;
const patternCache = new Map<string, RegExp>();

function getPattern(prefix: string): RegExp {
  let re = patternCache.get(prefix);
  if (!re) {
    const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    re = new RegExp(`^${escaped}-[a-z0-9]+(?:-[a-z0-9]+)*(?:__[a-z0-9]+(?:-[a-z0-9]+)*)?$`);
    patternCache.set(prefix, re);
  }
  return re;
}

export default defineCssRule<ClassNamingOptions>(
  {
    id: "ui/css-class-naming",
    description: "类名格式为 .ui-<组件> 或 .ui-<组件>__<部位>（前缀可配置），不用修饰类。",
    message: "类名只用 .ui-<组件> 和 .ui-<组件>__<部位>（可通过 prefix 选项自定义前缀）。变体和状态用 data 属性（[data-variant=\"primary\"]），不要写 --修饰 类。",
    design: `${DESIGN} §6.2`,
    since: "0.1.0",
  },
  (root, report, options) => {
    const prefix = options.prefix ?? "ui";
    const valid = getPattern(prefix);
    root.walkRules((rule) => {
      selectorParser((selectors) => {
        selectors.walkClasses((cls) => {
          if (!valid.test(cls.value)) {
            const detail = prefix === "ui" ? `发现：.${cls.value}` : `期望前缀 .${prefix}-*，发现：.${cls.value}`;
            report(rule, detail, cls.value);
          }
        });
      }).processSync(rule.selector);
    });
  },
  {
    prefix: [(v: unknown) => typeof v === "string" && PREFIX_RE.test(v)],
  },
);
