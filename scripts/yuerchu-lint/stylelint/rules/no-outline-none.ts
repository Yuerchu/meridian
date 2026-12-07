import { A11Y, DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

export default defineCssRule(
  {
    id: "ui/css-no-outline-none",
    description: "组件里禁止去掉 outline。",
    message: "不要在组件里去掉 outline：焦点环统一由 base.css 用 [data-focus-visible] 绘制，高对比度模式也依赖它。需要调整位置时改 outline-offset。",
    design: `${DESIGN} §8 / ${A11Y} §2.1`,
    since: "0.1.0",
  },
  (root, report) => {
    root.walkDecls(/^outline(-style|-width)?$/, (decl) => {
      if (/^(none|0(px)?)$/.test(decl.value.trim())) report(decl);
    });
  },
);
