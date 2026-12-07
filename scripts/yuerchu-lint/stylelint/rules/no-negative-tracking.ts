import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

export default defineCssRule(
  {
    id: "ui/css-no-negative-tracking",
    description: "禁止字面的负字距。",
    message: "中文加负字距会挤在一起。只有 22px 以上的标题可以用 letter-spacing: var(--tracking-tight)。",
    design: `${DESIGN} §4.7`,
    since: "0.1.0",
  },
  (root, report) => {
    root.walkDecls("letter-spacing", (decl) => {
      if (/(^|\s)-(\d|\.\d)/.test(decl.value)) report(decl);
    });
  },
);
