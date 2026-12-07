import selectorParser from "postcss-selector-parser";
import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

const REPLACEMENT: Record<string, string> = {
  ":hover": "[data-hovered]",
  ":active": "[data-pressed]",
  ":focus": "[data-focused]",
  ":focus-visible": "[data-focus-visible]",
  ":focus-within": "[data-focus-within]",
  ":disabled": "[data-disabled]",
  ":checked": "[data-selected]",
  ":invalid": "[data-invalid]",
};

export default defineCssRule(
  {
    id: "ui/css-state-data-attr",
    description: "状态选择器用 React Aria 的 data 属性，不用伪类。",
    message: "交互状态用 React Aria 提供的 data 属性：它排除了触屏上粘住的悬停，键盘和指针按下都会触发，非原生元素上也能用。",
    design: `${DESIGN} §6.3`,
    since: "0.1.0",
  },
  (root, report) => {
    root.walkRules((rule) => {
      selectorParser((selectors) => {
        selectors.walkPseudos((pseudo) => {
          const replacement = REPLACEMENT[pseudo.value];
          if (replacement) report(rule, `把 ${pseudo.value} 换成 ${replacement}。`, pseudo.value);
        });
      }).processSync(rule.selector);
    });
  },
);
