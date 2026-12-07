import type { TSESTree } from "@typescript-eslint/utils";
import { DESIGN } from "../../meta.ts";
import { defineRule } from "../define-rule.ts";

/** 形如 zh-CN、en、en-US、zh-Hans-CN 的语言标记 */
const LOCALE = /^[a-z]{2,3}(-[A-Za-z]{2,4})*(-[A-Z]{2})?$/;
const LOCALE_METHODS = new Set(["toLocaleString", "toLocaleDateString", "toLocaleTimeString", "localeCompare"]);

function calleeName(callee: TSESTree.Expression): string | undefined {
  if (callee.type === "MemberExpression" && callee.property.type === "Identifier") {
    const object = callee.object.type === "Identifier" ? callee.object.name : undefined;
    return object === "Intl" ? `Intl.${callee.property.name}` : callee.property.name;
  }
  return undefined;
}

export default defineRule(
  {
    id: "ui/no-hardcoded-locale",
    description: "格式化和排序跟随 UIProvider 的语言，不写死 zh-CN。",
    message:
      "不要把语言写死在 toLocaleString / Intl.* 里：使用方在 UIProvider 里换了语言，这里不会跟着变。数字用 React Aria 的 useNumberFormatter，日期用 useDateFormatter，排序用 useCollator；时长和 token 数用 lib/format。",
    design: `${DESIGN} §8`,
    since: "0.1.0",
  },
  (_context, report) => {
    const check = (node: TSESTree.CallExpression | TSESTree.NewExpression) => {
      const name = calleeName(node.callee);
      if (!name || !(name.startsWith("Intl.") || LOCALE_METHODS.has(name))) return;
      for (const arg of node.arguments) {
        if (arg.type === "Literal" && typeof arg.value === "string" && LOCALE.test(arg.value)) report(arg);
      }
    };
    return { CallExpression: check, NewExpression: check };
  },
);
