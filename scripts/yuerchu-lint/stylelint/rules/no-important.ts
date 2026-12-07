import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

export default defineCssRule(
  {
    id: "ui/css-no-important",
    description: "禁止 !important。",
    message: "不要用 !important。组件在 components 层，优先级问题通过层叠顺序或选择器解决。",
    design: `${DESIGN} §6.1`,
    since: "0.1.0",
  },
  (root, report) => {
    root.walkDecls((decl) => {
      if (decl.important) report(decl, undefined, "!important");
    });
  },
);
