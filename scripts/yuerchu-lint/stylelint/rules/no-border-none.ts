import { A11Y, DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

export default defineCssRule(
  {
    id: "ui/css-no-border-none",
    description: "不要用 border: none，用透明边框。",
    message: "需要“无边框”时写 border: 1px solid transparent，不要写 none 或 0：Windows 高对比度模式下透明边框会显示出来，元素才有边界。",
    design: `${DESIGN} §8 / ${A11Y} §2.1`,
    since: "0.1.0",
  },
  (root, report) => {
    root.walkDecls(/^border$/, (decl) => {
      if (/^(none|0(px)?)$/.test(decl.value.trim())) report(decl);
    });
  },
);
