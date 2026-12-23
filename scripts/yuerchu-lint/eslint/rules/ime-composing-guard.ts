import type { TSESTree } from "@typescript-eslint/utils";
import { DESIGN } from "../../meta.ts";
import { defineRule } from "../define-rule.ts";

function unwrapChain(node: TSESTree.Node): TSESTree.Node {
  return node.type === "ChainExpression" ? node.expression : node;
}

function isKeyCodeAccess(node: TSESTree.Node): boolean {
  const inner = unwrapChain(node);
  return inner.type === "MemberExpression" && !inner.computed && inner.property.type === "Identifier" && inner.property.name === "keyCode";
}

function isLiteral229(node: TSESTree.Node): boolean {
  return node.type === "Literal" && node.value === 229;
}

function isKeyCode229(node: TSESTree.Node, negated: boolean): boolean {
  const inner = unwrapChain(node);
  if (negated && inner.type === "UnaryExpression" && inner.operator === "!") {
    return isKeyCode229(inner.argument, false);
  }
  if (inner.type !== "BinaryExpression") return false;
  const expectedOp = negated ? inner.operator === "!==" || inner.operator === "!=" : inner.operator === "===" || inner.operator === "==";
  if (!expectedOp) return false;
  return (isKeyCodeAccess(inner.left) && isLiteral229(inner.right)) || (isLiteral229(inner.left) && isKeyCodeAccess(inner.right));
}

function hasKeyCode229InLogical(node: TSESTree.LogicalExpression, op: "||" | "&&", negated: boolean): boolean {
  const check = (branch: TSESTree.Expression): boolean => {
    if (branch.type === "LogicalExpression" && branch.operator === op) {
      return hasKeyCode229InLogical(branch, op, negated);
    }
    return isKeyCode229(branch, negated);
  };
  return check(node.left) || check(node.right);
}

export default defineRule(
  {
    id: "ui/ime-composing-guard",
    description: "判断输入法组合态（isComposing）时必须同时检查 keyCode === 229，或统一使用 isImeComposing。",
    message:
      "不能只判断 isComposing：macOS Safari 在按 Enter 确认原字母上屏时会先派发 compositionend 再派发 keydown，此时 isComposing 已为 false 但 keyCode 仍为 229。请改用 lib/ime 的 isImeComposing(e)，或同时判断 keyCode === 229（取反时配 && e.keyCode !== 229）。",
    design: `${DESIGN} §8`,
    since: "0.1.0",
  },
  (_context, report) => ({
    MemberExpression(node) {
      if (node.computed || node.property.type !== "Identifier" || node.property.name !== "isComposing") return;
      if (node.parent.type === "AssignmentExpression" && node.parent.left === node) return;

      let current: TSESTree.Node = node;
      if (current.parent?.type === "ChainExpression") current = current.parent;
      if (
        current.parent?.type === "CallExpression" &&
        current.parent.callee.type === "Identifier" &&
        current.parent.callee.name === "Boolean" &&
        current.parent.arguments[0] === current
      ) {
        current = current.parent;
      }

      let negated = false;
      if (current.parent?.type === "UnaryExpression" && current.parent.operator === "!") {
        negated = true;
        current = current.parent;
      }

      const requiredOp: "||" | "&&" = negated ? "&&" : "||";
      let topLogical: TSESTree.LogicalExpression | null = null;
      while (current.parent?.type === "LogicalExpression" && current.parent.operator === requiredOp) {
        topLogical = current.parent;
        current = current.parent;
      }

      if (!topLogical || !hasKeyCode229InLogical(topLogical, requiredOp, negated)) {
        report(node);
      }
    },
  }),
);
