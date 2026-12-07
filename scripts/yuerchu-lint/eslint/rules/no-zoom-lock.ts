import type { TSESTree } from "@typescript-eslint/utils";
import { DESIGN } from "../../meta.ts";
import { defineRule } from "../define-rule.ts";

/** viewport 字符串里锁缩放的写法：maximum-scale=…、user-scalable=no / 0 */
const LOCK = /maximum-scale\s*=|user-scalable\s*=\s*(no|0)\b/i;

function keyName(node: TSESTree.Property) {
  if (node.key.type === "Identifier") return node.key.name;
  if (node.key.type === "Literal") return String(node.key.value);
  return undefined;
}

export default defineRule(
  {
    id: "ui/no-zoom-lock",
    description: "不锁定页面缩放。",
    message:
      "锁定缩放后，低视力用户没法双指放大看清文字（WCAG 1.4.4）。viewport 只写 width=device-width, initial-scale=1；Next.js 的 viewport 导出里不写 maximumScale、userScalable: false。iOS 聚焦输入框时放大页面，要把触屏上的输入框字号改到 16px（var(--text-body-lg)），不靠锁缩放。",
    design: `${DESIGN} §8`,
    since: "0.1.0",
  },
  (_context, report) => ({
    Literal(node) {
      if (typeof node.value === "string" && LOCK.test(node.value)) report(node);
    },
    TemplateElement(node) {
      if (LOCK.test(node.value.cooked ?? node.value.raw)) report(node);
    },
    Property(node) {
      const name = keyName(node);
      if (name === "maximumScale") report(node);
      if (name === "userScalable" && node.value.type === "Literal" && node.value.value === false) report(node);
    },
  }),
);
