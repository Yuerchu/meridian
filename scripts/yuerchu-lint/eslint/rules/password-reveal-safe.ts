import type { TSESTree } from "@typescript-eslint/utils";
import { A11Y, DESIGN } from "../../meta.ts";
import { defineRule, getAttr, hasSpread, staticValue } from "../define-rule.ts";

/** 表达式里有没有字面量 "password"，例如 revealed ? "text" : "password" */
function mentionsPassword(node: TSESTree.Node): boolean {
  switch (node.type) {
    case "Literal":
      return node.value === "password";
    case "TemplateLiteral":
      return node.quasis.some((q) => q.value.cooked === "password");
    case "ConditionalExpression":
      return mentionsPassword(node.consequent) || mentionsPassword(node.alternate);
    case "LogicalExpression":
      return mentionsPassword(node.left) || mentionsPassword(node.right);
    case "TSAsExpression":
      return mentionsPassword(node.expression);
    default:
      return false;
  }
}

export default defineRule(
  {
    id: "ui/password-reveal-safe",
    description: "能切换成明文显示的密码框，必须设置 spellCheck={false}。",
    message:
      "密码框切换成明文（type=\"text\"）后，Chrome 增强型拼写检查和 Edge 的 Microsoft Editor 会把内容发到云端检查，密码也会被发出去。在输入框上固定写 spellCheck={false}。",
    design: `${DESIGN} §8 / ${A11Y} §3.2`,
    since: "0.3.0",
  },
  (_context, report) => ({
    JSXOpeningElement(node) {
      const typeAttr = getAttr(node, "type");
      if (!typeAttr || staticValue(typeAttr) !== undefined) return;
      const value = typeAttr.value;
      const expr = value?.type === "JSXExpressionContainer" && value.expression.type !== "JSXEmptyExpression" ? value.expression : undefined;
      const autoComplete = staticValue(getAttr(node, "autoComplete"));
      const isPassword =
        (expr !== undefined && mentionsPassword(expr)) || autoComplete === "current-password" || autoComplete === "new-password";
      if (!isPassword) return;

      const spellCheck = getAttr(node, "spellCheck");
      if (!spellCheck && hasSpread(node)) return;
      if (staticValue(spellCheck) !== "false") report(spellCheck ?? typeAttr);
    },
  }),
);
