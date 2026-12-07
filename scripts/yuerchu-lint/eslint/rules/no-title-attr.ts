import { A11Y, DESIGN } from "../../meta.ts";
import { defineRule, elementName, getAttr } from "../define-rule.ts";

export default defineRule(
  {
    id: "ui/no-title-attr",
    description: "禁止 title 属性和 SVG 里的 <title>：它们会弹出浏览器原生提示。",
    message:
      "不要用 title：浏览器原生提示键盘和触屏用户看不到，读屏支持也不稳定。名称写在 aria-label，视觉提示用 <Tooltip>；SVG 图标加 aria-hidden=\"true\"。",
    design: `${DESIGN} §8 / ${A11Y} §1`,
    since: "0.1.0",
  },
  (_context, report) => ({
    JSXOpeningElement(node) {
      const title = getAttr(node, "title");
      if (title) report(title);
      if (elementName(node) === "title") report(node);
    },
  }),
);
