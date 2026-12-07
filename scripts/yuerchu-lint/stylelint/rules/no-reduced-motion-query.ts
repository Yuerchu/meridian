import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

export default defineCssRule(
  {
    id: "ui/css-no-reduced-motion-query",
    description: "组件里不写 prefers-reduced-motion 媒体查询。",
    message: "减弱动效由 tokens.css 统一处理（同时支持系统偏好和 data-motion 手动切换）。组件只要用 --dur-*、--press-scale 等 token，就会自动生效。",
    design: `${DESIGN} §5.1`,
    since: "0.1.0",
  },
  (root, report) => {
    root.walkAtRules("media", (atRule) => {
      if (atRule.params.includes("prefers-reduced-motion")) report(atRule);
    });
  },
);
