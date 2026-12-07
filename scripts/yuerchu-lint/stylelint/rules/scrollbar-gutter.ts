import type { Declaration } from "postcss";
import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

const SCROLL_Y = /^(auto|scroll)$/i;

function reservesGutter(value: string): boolean {
  const v = value.trim().toLowerCase();
  return /\bstable\b/.test(v) || v.startsWith("var(");
}

export default defineCssRule(
  {
    id: "ui/css-scrollbar-gutter",
    description: "纵向滚动容器需声明 scrollbar-gutter: stable，防止经典滚动条显隐导致横向跳动。",
    message:
      "纵向滚动容器（overflow-y: auto/scroll 或 overflow: auto/scroll）需要配合 scrollbar-gutter: stable 预留滚动条槽位，防止 Windows 与常驻滚动条 macOS 下内容增删或切换长短页时发生横向跳动。确需紧贴内容或由子容器自己滚动时，请单行豁免并说明原因。",
    design: `${DESIGN} §6.5`,
    since: "0.2.0",
  },
  (root, report) => {
    root.walkRules((rule) => {
      let verticalScrollDecl: Declaration | null = null;
      let hasStableGutter = false;

      rule.each((node) => {
        if (node.type !== "decl") return;
        const prop = node.prop.toLowerCase();
        const parts = node.value.trim().split(/\s+/);
        if (prop === "overflow-y") {
          verticalScrollDecl = SCROLL_Y.test(parts[0] ?? "") ? node : null;
        } else if (prop === "overflow") {
          const yVal = parts.length === 1 ? parts[0] : parts.length === 2 ? parts[1] : "";
          verticalScrollDecl = SCROLL_Y.test(yVal ?? "") ? node : null;
        } else if (prop === "scrollbar-gutter") {
          hasStableGutter = reservesGutter(node.value);
        }
      });

      if (verticalScrollDecl && !hasStableGutter) {
        report(verticalScrollDecl, "纵向滚动容器缺少 scrollbar-gutter: stable");
      }
    });
  },
);
