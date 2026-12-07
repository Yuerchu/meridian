import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

export default defineCssRule(
  {
    id: "ui/css-in-layer",
    description: "组件样式必须写在 @layer components 里。",
    message: "组件样式要包在 @layer components { } 里，这样使用者的 Tailwind 工具类（utilities 层）能直接覆盖，不需要 !important。",
    design: `${DESIGN} §6.1`,
    since: "0.1.0",
  },
  (root, report) => {
    root.each((node) => {
      if (node.type === "comment") return;
      if (node.type === "atrule" && node.name === "layer" && node.params.trim() === "components" && node.nodes) return;
      report(node);
    });
  },
);
