import { DESIGN } from "../../meta.ts";
import { defineRule } from "../define-rule.ts";

/** 唯一允许判断减弱动效的文件：它把判断结果换成一组 token 交给组件 */
const MOTION_LIB = /[\\/]src[\\/]lib[\\/]motion\.ts$/;
/** 动效 token 的 CSS 变量名 */
const MOTION_VAR = /^--(dur|ease)-|^--(press-scale|enter-distance|enter-scale|swap-blur|swap-distance|swap-scale)$/;

export default defineRule(
  {
    id: "ui/no-reduced-motion-branch",
    description: "禁止在组件代码里判断减弱动效，或从 CSS 读动效 token。",
    message:
      "不要在 JS 里判断减弱动效（useReducedMotion、matchMedia），也不要用 getPropertyValue 读 --dur-*、--ease-* 这些动效变量。CSS 动画直接用 token；JS 动画（Motion）用 lib/motion 的 useMotionTokens()（渲染里）或 currentMotionTokens()（回调里），拿到的已经按减弱动效换好了值。",
    design: `${DESIGN} §5.1、§5.5`,
    since: "0.1.0",
  },
  (context, report) => {
    if (MOTION_LIB.test(context.filename)) return {};
    return {
      Identifier(node) {
        // import { useReducedMotion } 的 imported 和 local 是两个同名节点，只报一次
        if (node.parent.type === "ImportSpecifier" && node.parent.local === node && node.parent.imported !== node) return;
        if (node.name === "useReducedMotion") report(node);
      },
      Literal(node) {
        if (typeof node.value === "string" && node.value.includes("prefers-reduced-motion")) report(node);
      },
      TemplateElement(node) {
        if (node.value.raw.includes("prefers-reduced-motion")) report(node);
      },
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type !== "MemberExpression" || callee.property.type !== "Identifier" || callee.property.name !== "getPropertyValue") return;
        const arg = node.arguments[0];
        if (arg?.type === "Literal" && typeof arg.value === "string" && MOTION_VAR.test(arg.value)) report(node);
      },
    };
  },
);
