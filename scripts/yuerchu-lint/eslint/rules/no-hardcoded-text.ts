import type { TSESTree } from "@typescript-eslint/utils";
import { DESIGN } from "../../meta.ts";
import { defineRule } from "../define-rule.ts";

const HAN = /\p{Script=Han}/u;
/** 文案表、示例、测试里可以直接写中文 */
const EXEMPT_FILE = /\.(strings\.ts|examples\.tsx|test\.tsx?)$/;
/** docgen --check 逐字校验这两份 CLDR 语言数据；相邻组件、数据加载器仍检查。 */
const EMOJI_LOCALE_TABLE = /(?:^|[\\/])components[\\/]emoji-picker[\\/]emoji-data-(?:zh|en)\.ts$/;

/** 给开发者看的文字（抛出的错误、控制台）不是界面文案 */
function isDeveloperText(node: TSESTree.Node): boolean {
  for (let p = node.parent; p; p = p.parent) {
    if (p.type === "NewExpression" && p.callee.type === "Identifier" && /Error$/.test(p.callee.name)) return true;
    if (p.type === "ThrowStatement") return true;
    if (p.type === "CallExpression" && p.callee.type === "MemberExpression" && p.callee.object.type === "Identifier" && p.callee.object.name === "console") return true;
    if (p.type === "TSLiteralType" || p.type === "ImportDeclaration") return true;
    if (p.type === "Program" || p.type === "FunctionDeclaration" || p.type === "ArrowFunctionExpression") return false;
  }
  return false;
}

export default defineRule(
  {
    id: "ui/no-hardcoded-text",
    description: "组件里的界面文字写在文案表（<名称>.strings.ts）里，跟着 UIProvider 的语言切换。",
    message:
      "不要在组件里写死中文：使用方把 UIProvider 换成英文后，这里还是中文。把文字放进同目录的 <名称>.strings.ts（defineStrings 写中文和英文），组件里用 lib/i18n 的 useStrings 取；带数量、名字的句子写成函数，不拼字符串。可以由使用方改的文字（aria-label、按钮文字）做成 prop，默认值从文案表取。",
    design: `${DESIGN} §8`,
    since: "0.1.0",
  },
  (context, report) => {
    if (EXEMPT_FILE.test(context.filename) || EMOJI_LOCALE_TABLE.test(context.filename)) return {};
    const check = (node: TSESTree.Node, text: string) => {
      if (HAN.test(text) && !isDeveloperText(node)) report(node);
    };
    return {
      Literal: (node) => typeof node.value === "string" && check(node, node.value),
      TemplateLiteral: (node) => check(node, node.quasis.map((q) => q.value.cooked ?? q.value.raw).join("")),
      JSXText: (node) => check(node, node.value),
    };
  },
);
