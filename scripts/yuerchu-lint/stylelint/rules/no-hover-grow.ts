import type { Declaration } from "postcss";
import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

/** 选择器是不是悬停态（[data-hovered]、:hover，含 :has() 里的） */
const HOVER = /\[data-hovered\]|:hover\b/;

/** 字面数字大于 1 的缩放：scale(1.05)、scale(1.1, 1.1)、scaleX(1.02)、scale: 1.05 */
function growsBeyondOne(decl: Declaration) {
  const value = decl.value.toLowerCase();
  let numbers: string[] = [];
  if (decl.prop === "scale") numbers = value.split(/\s+/);
  else if (decl.prop === "transform") {
    for (const m of value.matchAll(/\bscale(?:x|y|3d)?\(([^)]*)\)/g)) numbers.push(...(m[1] ?? "").split(/[\s,]+/));
  }
  return numbers.some((n) => {
    const v = n.endsWith("%") ? Number.parseFloat(n) / 100 : Number(n);
    return Number.isFinite(v) && v > 1;
  });
}

export default defineCssRule(
  {
    id: "ui/css-no-hover-grow",
    description: "悬停时不放大元素。",
    message:
      "悬停放大是生成式界面的典型痕迹，还会挤压旁边的内容、在触屏上没有对应。悬停只改颜色、边框或阴影（卡片用 var(--shadow-raised)）；缩放只用于按下，缩小到 var(--press-scale)。",
    design: `${DESIGN} §4.11`,
    since: "0.1.0",
  },
  (root, report) => {
    root.walkDecls((decl) => {
      const rule = decl.parent;
      if (rule?.type !== "rule" || !("selector" in rule) || !HOVER.test(String(rule.selector))) return;
      if (growsBeyondOne(decl)) report(decl, undefined, decl.value);
    });
  },
);
