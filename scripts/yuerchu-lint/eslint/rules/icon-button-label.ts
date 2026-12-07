import type { TSESTree } from "@typescript-eslint/utils";
import { DESIGN } from "../../meta.ts";
import { defineRule, elementName, getAttr, hasSpread } from "../define-rule.ts";

function hasVisibleChildren(node: TSESTree.JSXElement) {
  return node.children.some((child) => {
    if (child.type === "JSXText") return child.value.trim() !== "";
    if (child.type === "JSXExpressionContainer") return child.expression.type !== "JSXEmptyExpression";
    return true;
  });
}

/** React Aria 通过 slot 上下文给这些按钮提供读屏名称（跟随语言）：日历翻页、标签删除、数字框加减 */
const LABELLED_SLOTS = new Set(["previous", "next", "remove", "increment", "decrement"]);

function slotOf(opening: TSESTree.JSXOpeningElement) {
  const attr = getAttr(opening, "slot");
  return attr?.value?.type === "Literal" ? String(attr.value.value) : undefined;
}

export default defineRule(
  {
    id: "ui/icon-button-label",
    description: "只有图标、没有文字的按钮必须有 aria-label。",
    message: "这个按钮只有图标，读屏只能读出“按钮”。加上 aria-label 说明它做什么；Tooltip 只是视觉辅助，不能代替名称。",
    design: `${DESIGN} §7.1`,
    since: "0.1.0",
  },
  (_context, report) => ({
    JSXElement(node) {
      const opening = node.openingElement;
      if (!/Button$/.test(elementName(opening)) || hasSpread(opening)) return;
      if (!getAttr(opening, "icon") && !getAttr(opening, "iconRight")) return;
      if (hasVisibleChildren(node)) return;
      if (getAttr(opening, "aria-label") || getAttr(opening, "aria-labelledby")) return;
      const slot = slotOf(opening);
      if (slot && LABELLED_SLOTS.has(slot)) return;
      report(opening);
    },
  }),
);
