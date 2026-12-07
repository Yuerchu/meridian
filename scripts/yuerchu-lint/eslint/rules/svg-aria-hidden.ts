import { DESIGN } from "../../meta.ts";
import { defineRule, elementName, getAttr, hasSpread, staticValue } from "../define-rule.ts";

export default defineRule(
  {
    id: "ui/svg-aria-hidden",
    description: "装饰性 SVG 必须加 aria-hidden=\"true\"。",
    message:
      "SVG 图标是装饰性的，要加 aria-hidden=\"true\"，名称由所在的按钮或链接提供。确实需要读出的图形，写 role=\"img\" 加 aria-label。",
    design: `${DESIGN} §9`,
    since: "0.1.0",
  },
  (_context, report) => ({
    JSXOpeningElement(node) {
      if (elementName(node) !== "svg" || hasSpread(node)) return;
      if (staticValue(getAttr(node, "aria-hidden")) === "true") return;
      const labelled = staticValue(getAttr(node, "role")) === "img" && (getAttr(node, "aria-label") || getAttr(node, "aria-labelledby"));
      if (!labelled) report(node);
    },
  }),
);
