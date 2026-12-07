import { DESIGN } from "../../meta.ts";
import { defineRule } from "../define-rule.ts";

const PascalCase = /^[A-Z]/;

export default defineRule(
  {
    id: "ui/no-namespace-compound",
    description: "禁止 Dialog.Title = … 这类点号挂载的复合组件。",
    message:
      "\"use client\" 组件在服务端组件里拿不到点号属性。复合组件改用具名导出，例如 export function DialogTitle。",
    design: `${DESIGN} §7.2`,
    since: "0.1.0",
  },
  (_context, report) => ({
    AssignmentExpression(node) {
      const left = node.left;
      if (
        left.type === "MemberExpression" &&
        left.object.type === "Identifier" &&
        PascalCase.test(left.object.name) &&
        left.property.type === "Identifier" &&
        PascalCase.test(left.property.name)
      ) {
        report(node);
      }
    },
  }),
);
