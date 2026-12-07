import { AST_NODE_TYPES } from "@typescript-eslint/utils";
import { DESIGN } from "../../meta.ts";
import { defineRule, getAttr } from "../define-rule.ts";

const LAYOUT_DISPLAY = new Set(["flex", "inline-flex", "grid", "inline-grid"]);

export default defineRule(
  {
    id: "ui/no-inline-layout",
    description: "示例文件里禁止用 style={{ display: 'flex' | 'grid' }} 手写布局，统一使用 Stack 与 Grid。",
    message:
      "示例展示的代码会被使用方直接照抄，不要用内联 style={{ display: 'flex' | 'grid' }} 拼间距和排布。请改用 Stack 或 Grid，并通过规范的 gap 档位控制间距。",
    design: `${DESIGN} §4.5`,
    since: "0.2.0",
  },
  (_context, report) => ({
    JSXOpeningElement(node) {
      const styleAttr = getAttr(node, "style");
      if (!styleAttr?.value || styleAttr.value.type !== AST_NODE_TYPES.JSXExpressionContainer) return;
      const expr = styleAttr.value.expression;
      if (expr.type !== AST_NODE_TYPES.ObjectExpression) return;
      for (const prop of expr.properties) {
        if (prop.type !== AST_NODE_TYPES.Property || prop.computed) continue;
        const keyName =
          prop.key.type === AST_NODE_TYPES.Identifier
            ? prop.key.name
            : prop.key.type === AST_NODE_TYPES.Literal && typeof prop.key.value === "string"
              ? prop.key.value
              : null;
        if (keyName !== "display") continue;
        if (prop.value.type === AST_NODE_TYPES.Literal && typeof prop.value.value === "string" && LAYOUT_DISPLAY.has(prop.value.value)) {
          report(prop, `发现 display: "${prop.value.value}"。`);
        }
      }
    },
  }),
);
