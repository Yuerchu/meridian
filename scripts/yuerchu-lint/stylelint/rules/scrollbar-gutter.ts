import type { Declaration } from "postcss";
import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

const NO_SCROLL_Y = /^(hidden|clip|visible)$/i;

function hasExplicitStable(value: string): boolean {
  return /\bstable\b/i.test(value);
}

export default defineCssRule(
  {
    id: "ui/css-scrollbar-gutter",
    description: "禁止在禁用纵向滚动（overflow 为 hidden / clip / visible）的容器上声明 scrollbar-gutter: stable。",
    message:
      "不要在禁用纵向滚动（overflow / overflow-y 为 hidden / clip / visible）的容器上写 scrollbar-gutter: stable（CSS Overflow 3 中 hidden 仍是滚动容器，会白白占出空白槽）；也不要对弹窗、弹层、列表、代码块等紧凑局部容器盲目添加 scrollbar-gutter: stable，以免在经典滚动条平台上右侧常驻一道空白槽或截断贴边底栏。",
    design: `${DESIGN} §6.5`,
    since: "0.2.0",
  },
  (root, report) => {
    root.walkRules((rule) => {
      let verticalNoScrollDecl: Declaration | null = null;
      let gutterDecl: Declaration | null = null;

      rule.each((node) => {
        if (node.type !== "decl") return;
        const prop = node.prop.toLowerCase();
        const parts = node.value.trim().split(/\s+/);
        if (prop === "overflow-y") {
          const val = parts[0] ?? "";
          verticalNoScrollDecl = NO_SCROLL_Y.test(val) ? node : null;
        } else if (prop === "overflow") {
          const yVal = parts.length === 1 ? parts[0] : parts.length === 2 ? parts[1] : "";
          verticalNoScrollDecl = NO_SCROLL_Y.test(yVal ?? "") ? node : null;
        } else if (prop === "scrollbar-gutter") {
          gutterDecl = node;
        }
      });

      if (verticalNoScrollDecl && gutterDecl && hasExplicitStable((gutterDecl as Declaration).value)) {
        report(gutterDecl, "禁用纵向滚动（hidden / clip / visible）时禁止声明 scrollbar-gutter: stable（浏览器仍会预留空白槽位）");
      }
    });
  },
);
