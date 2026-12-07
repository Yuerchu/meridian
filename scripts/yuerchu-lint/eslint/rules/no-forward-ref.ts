import { DESIGN } from "../../meta.ts";
import { defineRule } from "../define-rule.ts";

export default defineRule(
  {
    id: "ui/no-forward-ref",
    description: "禁止 forwardRef，React 19 直接把 ref 当 prop 传。",
    message: "React 19 起 ref 是普通 prop，在 props 类型里声明 ref 并直接传下去，不要用 forwardRef。",
    design: `${DESIGN} §7.1`,
    since: "0.1.0",
  },
  (_context, report) => ({
    CallExpression(node) {
      const callee = node.callee;
      const name =
        callee.type === "Identifier" ? callee.name : callee.type === "MemberExpression" && callee.property.type === "Identifier" ? callee.property.name : "";
      if (name === "forwardRef") report(node);
    },
  }),
);
