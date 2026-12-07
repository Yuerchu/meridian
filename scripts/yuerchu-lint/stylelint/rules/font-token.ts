import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

const SPLIT_PROPS = new Set(["font-size", "line-height", "font-weight", "font-family"]);

export default defineCssRule(
  {
    id: "ui/css-font-token",
    description: "字号用 font: var(--text-*) 整组引用。",
    message: "字号、行高、字重是一组，用 font: var(--text-body) 这类组合 token 整组引用，不要分开写 font-size / line-height / font-weight / font-family。",
    design: `${DESIGN} §4.7`,
    since: "0.1.0",
  },
  (root, report) => {
    root.walkDecls((decl) => {
      // 行内代码相对周围文字缩小一点：只能用 --text-code-scale（字号跟着周围的文字走，没法用整组的 font）
      if (decl.prop === "font-size" && decl.value.trim() === "var(--text-code-scale)") return;
      if (SPLIT_PROPS.has(decl.prop)) report(decl, `发现：${decl.prop}`, decl.prop);
      if (decl.prop === "font" && !/^(var\(--text-[a-z0-9-]+\)|inherit)$/.test(decl.value.trim())) report(decl, `发现：font: ${decl.value}`);
    });
  },
);
