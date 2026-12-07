import type { TSESTree } from "@typescript-eslint/utils";
import { A11Y, DESIGN } from "../../meta.ts";
import { defineRule, elementName, getAttr, staticValue } from "../define-rule.ts";

const INPUTS = new Set(["input", "Input", "TextField"]);

/** 是否在 .map(...) / Array.from(..., fn) 的回调里，也就是"每一格一个输入框"的写法 */
function inIteration(node: TSESTree.Node): boolean {
  for (let current = node.parent; current; current = current.parent) {
    if (current.type !== "ArrowFunctionExpression" && current.type !== "FunctionExpression") continue;
    const call = current.parent;
    if (call?.type !== "CallExpression" || !call.arguments.includes(current)) continue;
    const callee = call.callee;
    if (callee.type === "MemberExpression" && callee.property.type === "Identifier" && ["map", "from"].includes(callee.property.name)) return true;
  }
  return false;
}

export default defineRule(
  {
    id: "ui/otp-single-input",
    description: "验证码只用一个原生 input，不要每一位一个输入框。",
    message:
      "验证码只用一个 input（autocomplete=\"one-time-code\"），格子用 CSS 画出来；需要时直接用 OTPField。每一位一个输入框会让短信自动填充只填进第一格、粘贴失效、读屏念成多个输入框。",
    design: `${DESIGN} §8 / ${A11Y} §3.4`,
    since: "0.3.0",
  },
  (_context, report) => {
    let oneTimeCodeCount = 0;
    return {
      JSXOpeningElement(node) {
        const isOneTimeCode = staticValue(getAttr(node, "autoComplete")) === "one-time-code";
        if (isOneTimeCode && ++oneTimeCodeCount > 1) return report(node, "同一个文件里出现了多个 one-time-code 输入框。");
        if (!INPUTS.has(elementName(node)) || !inIteration(node)) return;
        const maxLength = getAttr(node, "maxLength");
        if (isOneTimeCode || staticValue(maxLength) === "1") report(node, "在循环里为每一位渲染了一个输入框。");
      },
    };
  },
);
