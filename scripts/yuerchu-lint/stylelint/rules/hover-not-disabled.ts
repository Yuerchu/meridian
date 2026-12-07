import selectorParser from "postcss-selector-parser";
import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

export default defineCssRule(
  {
    id: "ui/css-hover-not-disabled",
    description: "悬停、按下样式必须排除禁用态。",
    message: "悬停和按下样式要排除禁用态，否则禁用的元素悬停时也会变色。写成 [data-hovered]:not([data-disabled])。",
    design: `${DESIGN} §6.3`,
    since: "0.1.0",
  },
  (root, report) => {
    root.walkRules((rule) => {
      selectorParser((selectors) => {
        selectors.each((selector) => {
          // 按组合符切成复合选择器，逐个检查
          let compound: string[] = [];
          const flush = () => {
            const text = compound.join("");
            const interactive = /\[data-(hovered|pressed)\]/.test(text);
            if (interactive && !/:not\([^)]*\[data-disabled\]/.test(text)) report(rule, `选择器：${selector.toString().trim()}`);
            compound = [];
          };
          selector.each((node) => {
            if (node.type === "combinator") flush();
            else compound.push(node.toString());
          });
          flush();
        });
      }).processSync(rule.selector);
    });
  },
);
