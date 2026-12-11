import type { Declaration, Node, Rule } from "postcss";
import selectorParser from "postcss-selector-parser";
import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

const SCROLL_Y = /^(auto|scroll)$/i;
const POSITIONED = /^(relative|absolute|fixed|sticky)$/i;
const CONTAIN_LAYOUT = /\b(layout|content|strict)\b/i;

function establishesContainingBlock(rule: Rule): boolean {
  let ok = false;
  rule.each((node) => {
    if (node.type !== "decl") return;
    const prop = node.prop.toLowerCase();
    const val = node.value.trim();
    if (prop === "position" && POSITIONED.test(val)) ok = true;
    else if (prop === "contain" && CONTAIN_LAYOUT.test(val)) ok = true;
  });
  return ok;
}

/** 取每个复合选择器最右端的类名（如 `.a > .b[data-x]` → `b`）；无类名时返回 null */
function tailClasses(selectorText: string): (string | null)[] {
  const result: (string | null)[] = [];
  selectorParser((selectors) => {
    selectors.each((sel) => {
      let lastClass: string | null = null;
      for (const node of sel.nodes) {
        if (node.type === "combinator") lastClass = null;
        else if (node.type === "class") lastClass = node.value;
      }
      result.push(lastClass);
    });
  }).processSync(selectorText);
  return result;
}

/** 判断规则是否是不带媒体查询的基类声明（如 `.ui-scroll-area { position: relative; }`） */
function isUnconditionalRule(rule: Rule): boolean {
  let cur: Node | undefined = rule.parent;
  while (cur) {
    if (cur.type === "atrule" && "name" in cur && String(cur.name).toLowerCase() !== "layer") return false;
    cur = cur.parent;
  }
  return true;
}

/** 判断选择器是否是不带伪类/属性条件的基础类名选择器（如 `.ui-scroll-area`） */
function baseClassNames(selectorText: string): string[] {
  const names: string[] = [];
  selectorParser((selectors) => {
    selectors.each((sel) => {
      const meaningful = sel.nodes.filter((n) => n.type !== "comment");
      if (meaningful.length === 1 && meaningful[0]?.type === "class") {
        names.push(meaningful[0].value);
      }
    });
  }).processSync(selectorText);
  return names;
}

export default defineCssRule(
  {
    id: "ui/css-scroll-containing-block",
    description: "纵向滚动容器需建立定位包含块（position: relative / absolute / fixed / sticky 或 contain: layout）。",
    message:
      "纵向滚动容器（overflow-y: auto/scroll 或 overflow: auto/scroll）需要声明 position: relative（或 absolute / fixed / sticky / contain: layout）建立定位包含块。否则内部的 position: absolute 后代（例如 React Aria 的 VisuallyHidden 隐藏输入框）会逸出滚动裁剪区，停留在外层文档或外层容器坐标上，引发双重全局滚动条或点击聚焦时外层误滚露出大块空白。若是无子元素的输入框或由外层定位的弹层，请单行豁免并说明原因。",
    design: `${DESIGN} §6.5`,
    since: "0.2.0",
  },
  (root, report) => {
    const positionedBaseClasses = new Set<string>();
    root.walkRules((rule) => {
      if (!isUnconditionalRule(rule) || !establishesContainingBlock(rule)) return;
      for (const cls of baseClassNames(rule.selector)) positionedBaseClasses.add(cls);
    });

    root.walkRules((rule) => {
      let verticalScrollDecl: Declaration | null = null;
      rule.each((node) => {
        if (node.type !== "decl") return;
        const prop = node.prop.toLowerCase();
        const parts = node.value.trim().split(/\s+/);
        if (prop === "overflow-y") {
          verticalScrollDecl = SCROLL_Y.test(parts[0] ?? "") ? node : null;
        } else if (prop === "overflow") {
          const yVal = parts.length === 1 ? parts[0] : parts.length === 2 ? parts[1] : "";
          verticalScrollDecl = SCROLL_Y.test(yVal ?? "") ? node : null;
        }
      });

      if (!verticalScrollDecl) return;
      if (establishesContainingBlock(rule)) return;

      const tails = tailClasses(rule.selector);
      if (tails.length > 0 && tails.every((cls) => cls !== null && positionedBaseClasses.has(cls))) return;

      report(verticalScrollDecl, "纵向滚动容器缺少 position: relative（或定位包含块）");
    });
  },
);
