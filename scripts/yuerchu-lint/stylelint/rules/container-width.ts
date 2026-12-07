import type { Declaration } from "postcss";
import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

/** container-type: inline-size / size，或 container 简写里斜杠后面是 inline-size / size */
function makesSizeContainer(decl: Declaration) {
  const value = decl.value.trim().toLowerCase();
  if (decl.prop === "container-type") return /\b(inline-size|size)\b/.test(value);
  if (decl.prop === "container") return /\/\s*(inline-size|size)\b/.test(value);
  return false;
}

export default defineCssRule(
  {
    id: "ui/css-container-width",
    description: "做容器查询的元素要写明宽度。",
    message:
      "写了 container-type: inline-size 的元素不按内容决定自己的宽度，放进收缩包裹的父元素（flex 子项、fit-content、居中的示例区）会缩成 0。同一条规则里写上 width（通常是 width: 100%）或 inline-size。",
    design: `${DESIGN} §6.6`,
    since: "0.1.0",
  },
  (root, report) => {
    root.walkRules((rule) => {
      let container: Declaration | undefined;
      let hasWidth = false;
      rule.each((node) => {
        if (node.type !== "decl") return;
        if (makesSizeContainer(node)) container = node;
        if (node.prop === "width" || node.prop === "inline-size") hasWidth = true;
      });
      if (container && !hasWidth) report(container, undefined, `${container.prop}: ${container.value}`);
    });
  },
);
