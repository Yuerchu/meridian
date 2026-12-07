import type { TSESTree } from "@typescript-eslint/utils";
import { A11Y, DESIGN } from "../../meta.ts";
import { defineRule, elementName, getAttr, hasSpread } from "../define-rule.ts";

/** 需要标签的字段组件 */
const FIELDS = /^(?:\w*Field|TextArea|Select|ComboBox|DatePicker|DateRangePicker|Slider|RadioGroup|CheckboxGroup)$/;

function hasLabelChild(node: TSESTree.JSXElement): boolean {
  return node.children.some(
    (child) => child.type === "JSXElement" && (elementName(child.openingElement) === "Label" || hasLabelChild(child)),
  );
}

/** 放在带 label 的 SettingsRow 里：行的名称通过 React Aria context 关联到控件（aria-labelledby） */
function inLabelledSettingsRow(node: TSESTree.Node): boolean {
  for (let p = node.parent; p; p = p.parent) {
    if (p.type === "JSXElement" && elementName(p.openingElement) === "SettingsRow") return Boolean(getAttr(p.openingElement, "label"));
  }
  return false;
}

export default defineRule(
  {
    id: "ui/field-label",
    description: "字段组件必须有标签：label、aria-label 或 aria-labelledby（放在带 label 的 SettingsRow 里也算）。",
    message:
      "输入框必须有标签，否则读屏只能读出“编辑框”。写 label；确实不显示标签时写 aria-label。不要用 placeholder 代替标签：一输入就消失，部分读屏也不读。",
    design: `${DESIGN} §8 / ${A11Y} §4`,
    since: "0.2.0",
  },
  (_context, report) => ({
    JSXElement(node) {
      const opening = node.openingElement;
      if (!FIELDS.test(elementName(opening)) || hasSpread(opening)) return;
      if (getAttr(opening, "label") || getAttr(opening, "aria-label") || getAttr(opening, "aria-labelledby")) return;
      if (hasLabelChild(node)) return;
      if (inLabelledSettingsRow(node)) return;
      report(opening);
    },
  }),
);
