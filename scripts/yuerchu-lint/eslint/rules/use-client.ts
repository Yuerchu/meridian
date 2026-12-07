import { DESIGN } from "../../meta.ts";
import { defineRule } from "../define-rule.ts";

export default defineRule(
  {
    id: "ui/use-client",
    description: "组件文件第一行必须是 \"use client\"。",
    message: "组件库的组件都是客户端组件（React Aria 依赖浏览器事件），文件第一行要写 \"use client\";。",
    design: `${DESIGN} §7.3`,
    since: "0.1.0",
  },
  (_context, report) => ({
    Program(node) {
      const first = node.body[0];
      const ok = first?.type === "ExpressionStatement" && first.directive === "use client";
      if (!ok) report(first ?? node);
    },
  }),
);
