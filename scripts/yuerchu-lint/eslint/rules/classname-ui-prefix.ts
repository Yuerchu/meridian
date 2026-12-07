import type { TSESTree } from "@typescript-eslint/utils";
import { DESIGN } from "../../meta.ts";
import { defineRule, getAttr } from "../define-rule.ts";

/** 从 className 的字面部分里取出类名 */
function literalClasses(value: TSESTree.JSXAttribute["value"]): string[] {
  if (!value) return [];
  const texts: string[] = [];
  if (value.type === "Literal" && typeof value.value === "string") texts.push(value.value);
  if (value.type === "JSXExpressionContainer") {
    const expr = value.expression;
    if (expr.type === "Literal" && typeof expr.value === "string") texts.push(expr.value);
    if (expr.type === "TemplateLiteral") texts.push(...expr.quasis.map((q) => q.value.cooked ?? ""));
  }
  return texts.flatMap((t) => t.split(/\s+/)).filter(Boolean);
}

export default defineRule(
  {
    id: "ui/classname-ui-prefix",
    description: "组件里的字面类名必须以 ui- 开头。",
    message: "组件库的样式写在组件自己的 .css 里，类名统一用 ui-<组件> / ui-<组件>__<部位>；不要在组件里写 Tailwind 等工具类。",
    design: `${DESIGN} §6.2`,
    since: "0.1.0",
  },
  (_context, report) => ({
    JSXOpeningElement(node) {
      const attr = getAttr(node, "className");
      if (!attr) return;
      const bad = literalClasses(attr.value).filter((c) => !c.startsWith("ui-"));
      if (bad.length) report(attr, `发现：${bad.join(" ")}`);
    },
  }),
);
