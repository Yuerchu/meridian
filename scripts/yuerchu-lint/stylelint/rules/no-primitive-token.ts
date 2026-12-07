import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

const PRIMITIVE = /var\(\s*(--(?:neutral|blue|green|amber|red)-\d+|--white)\b/g;

export default defineCssRule(
  {
    id: "ui/css-no-primitive-token",
    description: "组件 CSS 只能引用语义 token，不能引用基础色板。",
    message: "组件里不要直接引用基础色板（--neutral-*、--blue-* 等），改用语义 token（--surface、--text、--accent、--danger-fg…），否则暗色模式和换主题都不会生效。",
    design: `${DESIGN} §4.1`,
    since: "0.1.0",
  },
  (root, report) => {
    root.walkDecls((decl) => {
      for (const match of decl.value.matchAll(PRIMITIVE)) report(decl, `发现：${match[1]}`, match[1]);
    });
  },
);
