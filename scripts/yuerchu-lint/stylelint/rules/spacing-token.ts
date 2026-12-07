import valueParser from "postcss-value-parser";
import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

const ALLOWED_UNITS = new Set(["lh", "rlh", "vh", "dvh", "svh", "lvh"]);

const PROPS = /^(padding|margin|gap|row-gap|column-gap)(-(top|right|bottom|left|inline|block)(-(start|end))?)?$/;

export default defineCssRule(
  {
    id: "ui/css-spacing-token",
    description: "间距必须用 --space-* token。",
    message: "间距只用 4px 网格上的 token：--space-1（4）、--space-2（8）、--space-3（12）、--space-4（16）、--space-5（20）、--space-6（24）、--space-8（32）…。允许 0、1px（用于抵消边框）、lh / rlh（按行高对齐文字），以及 vh / dvh（相对视口的位置）。",
    design: `${DESIGN} §4.6`,
    since: "0.1.0",
  },
  (root, report) => {
    root.walkDecls(PROPS, (decl) => {
      valueParser(decl.value).walk((node) => {
        if (node.type === "function" && node.value === "var") return false;
        if (node.type !== "word") return undefined;
        const unit = valueParser.unit(node.value);
        // lh / rlh 是"一行的高度"，用来和文字对齐（例如勾选框和第一行文字居中）；
        // vh / dvh / svh / lvh 是相对视口的位置（例如命令面板离顶部 15dvh）。都不是间距
        if (!unit || unit.unit === "" || ALLOWED_UNITS.has(unit.unit)) return undefined;
        const n = Math.abs(Number(unit.number));
        if (n === 0 || (n === 1 && unit.unit === "px")) return undefined;
        report(decl, `发现：${node.value}`, node.value);
        return undefined;
      });
    });
  },
);
