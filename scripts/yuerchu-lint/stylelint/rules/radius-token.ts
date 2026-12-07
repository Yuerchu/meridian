import valueParser from "postcss-value-parser";
import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

export default defineCssRule(
  {
    id: "ui/css-radius-token",
    description: "圆角必须用 --radius-* token。",
    message: "圆角按用途选 token：--radius-control / --radius-item / --radius-panel / --radius-surface / --radius-pill。嵌套时写 calc(外层圆角 - 内边距)；按钮 sm/lg 写 calc(var(--radius-control) ∓ 2px)。",
    design: `${DESIGN} §4.4`,
    since: "0.1.0",
  },
  (root, report) => {
    root.walkDecls(/^border(-[a-z]+)*-radius$/, (decl) => {
      valueParser(decl.value).walk((node) => {
        // calc/max/min 里只要引用了 token，就允许加减微调
        if (node.type === "function" && ["calc", "max", "min", "clamp"].includes(node.value) && valueParser.stringify(node).includes("var(--radius")) return false;
        if (node.type === "function" && node.value === "var") return false;
        if (node.type !== "word") return undefined;
        const unit = valueParser.unit(node.value);
        if (!unit || unit.unit === "") return undefined;
        if (Number(unit.number) === 0 || node.value === "50%") return undefined;
        report(decl, `发现：${node.value}`, node.value);
        return undefined;
      });
    });
  },
);
