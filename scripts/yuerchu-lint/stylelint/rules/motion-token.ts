import valueParser from "postcss-value-parser";
import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

const PROPS = /^(transition|animation)(-duration|-delay|-timing-function)?$/;
const EASING_WORDS = new Set(["ease", "ease-in", "ease-out", "ease-in-out", "linear", "step-start", "step-end"]);
const EASING_FUNCTIONS = new Set(["cubic-bezier", "steps", "linear"]);

export default defineCssRule(
  {
    id: "ui/css-motion-token",
    description: "动效时长和缓动曲线必须用 token。",
    message: "动效的时长和曲线用 token：--dur-instant / --dur-fast / --dur-standard / --dur-considered / --dur-spring / --dur-spin / --dur-shimmer，--ease-standard / --ease-enter / --ease-exit / --ease-spring。减弱动效模式靠替换这些 token 生效。",
    design: `${DESIGN} §5.2`,
    since: "0.1.0",
  },
  (root, report) => {
    root.walkDecls(PROPS, (decl) => {
      valueParser(decl.value).walk((node) => {
        if (node.type === "function" && node.value === "var") return false;
        if (node.type === "function" && EASING_FUNCTIONS.has(node.value)) {
          report(decl, `发现：${valueParser.stringify(node)}`, node.value);
          return false;
        }
        if (node.type === "word") {
          const unit = valueParser.unit(node.value);
          if (unit && (unit.unit === "ms" || unit.unit === "s") && Number(unit.number) !== 0) report(decl, `发现：${node.value}`, node.value);
          else if (EASING_WORDS.has(node.value)) report(decl, `发现：${node.value}`, node.value);
        }
        return undefined;
      });
    });
  },
);
