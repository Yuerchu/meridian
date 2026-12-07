import { A11Y, DESIGN } from "../../meta.ts";
import { defineRule, elementName, getAttr, isIntrinsic } from "../define-rule.ts";

const RAW = new Set(["button", "input", "select", "textarea", "a"]);
const CLICKABLE_ATTRS = ["onClick", "onMouseDown", "onPointerDown", "onKeyDown"];

export default defineRule(
  {
    id: "ui/no-raw-interactive",
    description: "组件里禁止原生交互元素和可点击的 div / span。",
    message:
      "交互元素统一用 React Aria 组件（Button、Link、Input、Select…），它们处理了键盘、焦点、按下状态和读屏。不要用 div/span 加点击事件模拟按钮。",
    design: `${DESIGN} §8 / ${A11Y} §4`,
    since: "0.1.0",
  },
  (_context, report) => ({
    JSXOpeningElement(node) {
      if (!isIntrinsic(node)) return;
      const name = elementName(node);
      if (RAW.has(name)) return report(node, `发现 <${name}>。`);
      if ((name === "div" || name === "span") && CLICKABLE_ATTRS.some((a) => getAttr(node, a))) {
        report(node, `发现带事件处理的 <${name}>。`);
      }
    },
  }),
);
