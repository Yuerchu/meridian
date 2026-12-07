import type { TSESLint, TSESTree } from "@typescript-eslint/utils";
import { A11Y } from "../../meta.ts";
import { defineRule, elementName, isIntrinsic } from "../define-rule.ts";

/** 外观由浏览器决定、改不动或改不全的原生控件 → 组件库里的替代 */
const ELEMENTS: Record<string, string> = {
  progress: "ProgressBar",
  meter: "Meter",
  details: "Disclosure",
  summary: "Disclosure",
  dialog: "Dialog",
  datalist: "ComboBox",
};

/** 浏览器原生弹窗：样式改不了，还会阻塞页面 */
const DIALOGS: Record<string, string> = {
  alert: "Toast 或 Dialog",
  confirm: "Dialog 的 useConfirm（`await confirm({ heading })`）",
  prompt: "带 TextField 的 Dialog",
};

const GLOBAL_OBJECTS = new Set(["window", "globalThis", "self"]);

export default defineRule(
  {
    id: "ui/no-native-widget",
    description: "不用外观由浏览器决定的原生控件（progress、details、dialog…）和 alert / confirm / prompt。",
    message:
      "这类原生控件的外观由浏览器和系统决定，样式改不动或改不全，和组件库其他部分对不上；alert / confirm / prompt 还会阻塞整个页面。换成组件库里对应的组件，它们的语义和键盘操作由 React Aria 处理。",
    design: `${A11Y} §2`,
    since: "0.3.0",
  },
  (context, report) => ({
    JSXOpeningElement(node) {
      if (!isIntrinsic(node)) return;
      const name = elementName(node);
      const replacement = ELEMENTS[name];
      if (replacement) report(node, `发现 <${name}>，改用 ${replacement}。`);
    },
    CallExpression(node) {
      const name = calleeName(context, node);
      if (name) report(node, `发现 ${name}()，改用 ${DIALOGS[name]}。`);
    },
  }),
);

/** alert(…) / window.confirm(…) 这类调用的函数名；同名的本地变量（例如 useConfirm 返回的 confirm）不算 */
function calleeName(context: Readonly<TSESLint.RuleContext<"violation", []>>, node: TSESTree.CallExpression) {
  const callee = node.callee;
  if (callee.type === "Identifier" && callee.name in DIALOGS) {
    return isLocal(context.sourceCode.getScope(node), callee.name) ? undefined : callee.name;
  }
  if (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.object.type === "Identifier" &&
    GLOBAL_OBJECTS.has(callee.object.name) &&
    callee.property.type === "Identifier" &&
    callee.property.name in DIALOGS
  ) {
    return callee.property.name;
  }
  return undefined;
}

function isLocal(scope: TSESLint.Scope.Scope | null, name: string) {
  for (let s = scope; s; s = s.upper) {
    const variable = s.set.get(name);
    if (variable && variable.defs.length > 0) return true;
  }
  return false;
}
