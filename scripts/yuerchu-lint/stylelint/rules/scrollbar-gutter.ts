import type { Declaration } from "postcss";
import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

const SCROLL_Y = /^(auto|scroll)$/i;
const NO_SCROLL_Y = /^(hidden|clip)$/i;

function reservesGutter(value: string): boolean {
  const v = value.trim().toLowerCase();
  return /\bstable\b/.test(v) || v.startsWith("var(");
}

function hasExplicitStable(value: string): boolean {
  return /\bstable\b/i.test(value);
}

export default defineCssRule(
  {
    id: "ui/css-scrollbar-gutter",
    description: "纵向滚动容器需声明 scrollbar-gutter: stable，且禁止与 overflow: hidden / clip 同时使用。",
    message:
      "纵向滚动容器（overflow-y: auto/scroll 或 overflow: auto/scroll）需要配合 scrollbar-gutter: stable 预留滚动条槽位，防止经典滚动条显隐导致横向跳动；不要在 overflow: hidden / clip 的容器上写 scrollbar-gutter: stable（CSS Overflow 3 中 hidden 仍是滚动容器，会白白占出空白槽）。确需紧贴内容或由子容器自己滚动时，请单行豁免并说明原因。",
    design: `${DESIGN} §6.5`,
    since: "0.2.0",
  },
  (root, report) => {
    root.walkRules((rule) => {
      let verticalScrollDecl: Declaration | null = null;
      let verticalClipDecl: Declaration | null = null;
      let gutterDecl: Declaration | null = null;
      let hasStableGutter = false;

      rule.each((node) => {
        if (node.type !== "decl") return;
        const prop = node.prop.toLowerCase();
        const parts = node.value.trim().split(/\s+/);
        if (prop === "overflow-y") {
          const val = parts[0] ?? "";
          verticalScrollDecl = SCROLL_Y.test(val) ? node : null;
          verticalClipDecl = NO_SCROLL_Y.test(val) ? node : null;
        } else if (prop === "overflow") {
          const yVal = parts.length === 1 ? parts[0] : parts.length === 2 ? parts[1] : "";
          verticalScrollDecl = SCROLL_Y.test(yVal ?? "") ? node : null;
          verticalClipDecl = NO_SCROLL_Y.test(yVal ?? "") ? node : null;
        } else if (prop === "scrollbar-gutter") {
          gutterDecl = node;
          hasStableGutter = reservesGutter(node.value);
        }
      });

      if (verticalScrollDecl && !hasStableGutter) {
        report(verticalScrollDecl, "纵向滚动容器缺少 scrollbar-gutter: stable");
      }
      if (verticalClipDecl && gutterDecl && hasExplicitStable((gutterDecl as Declaration).value)) {
        report(gutterDecl, "overflow 为 hidden / clip 时禁止声明 scrollbar-gutter: stable（浏览器仍会预留空白槽位）");
      }
    });
  },
);
