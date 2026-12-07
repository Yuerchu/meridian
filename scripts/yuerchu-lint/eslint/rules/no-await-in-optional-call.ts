import { defineRule } from "../define-rule.ts";

type Node = { type: string; [key: string]: unknown };

/** 参数里有没有 await（不进入函数体：回调里的 await 不会在调用时执行） */
function hasAwait(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const n = node as Node;
  if (n.type === "AwaitExpression") return true;
  if (n.type === "ArrowFunctionExpression" || n.type === "FunctionExpression") return false;
  return Object.entries(n).some(([key, value]) => key !== "parent" && (Array.isArray(value) ? value.some(hasAwait) : hasAwait(value)));
}

export default defineRule(
  {
    id: "ui/no-await-in-optional-call",
    description: "可选调用 f?.(…) 的参数里不要写 await。",
    message:
      "f?.(await x()) 在 f 不存在时整个参数都不会执行：await 后面的操作（复制、保存、请求）会被悄悄跳过。先把结果存到变量里，再调用：const ok = await x(); f?.(ok);",
    design: "AGENTS.md（检查器）",
    since: "0.1.0",
  },
  (_context, report) => ({
    CallExpression(node) {
      if (node.optional && node.arguments.some(hasAwait)) report(node);
    },
  }),
);
