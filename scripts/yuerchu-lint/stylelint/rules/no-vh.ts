import valueParser from "postcss-value-parser";
import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

export default defineCssRule(
  {
    id: "ui/css-no-vh",
    description: "视口高度用 dvh，不用 vh。",
    message:
      "手机浏览器的地址栏收起前，100vh 比实际可见区域高，底部的按钮和输入框会被挡住。改成 dvh（跟着可见区域变）；只想要最小可见高度时用 svh。",
    design: `${DESIGN} §8`,
    since: "0.1.0",
  },
  (root, report) => {
    root.walkDecls((decl) => {
      valueParser(decl.value).walk((node) => {
        if (node.type !== "word") return;
        const unit = valueParser.unit(node.value);
        if (unit && unit.unit.toLowerCase() === "vh") report(decl, undefined, node.value);
      });
    });
  },
);
