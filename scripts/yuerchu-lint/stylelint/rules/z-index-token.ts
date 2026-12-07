import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

export default defineCssRule(
  {
    id: "ui/css-z-index-token",
    description: "z-index 用层级 token。",
    message:
      "跨组件的层级写 var(--z-sticky) / var(--z-overlay) / var(--z-toast)；组件内部的前后关系只用 -1、0、1、2。随手写的 100、999 会和别的组件抢层级。",
    design: `${DESIGN} §6.7`,
    since: "0.1.0",
  },
  (root, report) => {
    root.walkDecls("z-index", (decl) => {
      const value = decl.value.trim();
      if (/^var\(--z-[\w-]+\)$/.test(value) || /^(-1|0|1|2|auto|inherit)$/.test(value)) return;
      report(decl, `发现：z-index: ${value}`);
    });
  },
);
