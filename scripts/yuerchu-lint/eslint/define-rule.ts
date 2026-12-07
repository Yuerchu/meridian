import { ESLintUtils, type TSESLint, type TSESTree } from "@typescript-eslint/utils";
import { formatMessage, type RuleMeta } from "../meta.ts";

export type Context = Readonly<TSESLint.RuleContext<"violation", []>>;
export type Report = (node: TSESTree.Node, extra?: string) => void;

/** 统一的规则外壳：报错信息由 meta 生成，规则实现只管找出违规的节点。 */
export function defineRule(meta: RuleMeta, create: (context: Context, report: Report) => TSESLint.RuleListener) {
  const rule = ESLintUtils.RuleCreator.withoutDocs({
    meta: {
      type: "problem",
      docs: { description: meta.description },
      messages: { violation: "{{message}}" },
      schema: [],
    },
    defaultOptions: [],
    create(context) {
      const report: Report = (node, extra) =>
        context.report({ node, messageId: "violation", data: { message: formatMessage(meta, extra) } });
      return create(context, report);
    },
  });
  return Object.assign(rule, { yuerchu: meta });
}

/* ---------- JSX 辅助函数 ---------- */

export function elementName(node: TSESTree.JSXOpeningElement): string {
  const name = node.name;
  if (name.type === "JSXIdentifier") return name.name;
  if (name.type === "JSXNamespacedName") return `${name.namespace.name}:${name.name.name}`;
  const parts: string[] = [];
  let current: TSESTree.JSXTagNameExpression = name;
  while (current.type === "JSXMemberExpression") {
    parts.unshift(current.property.name);
    current = current.object;
  }
  if (current.type === "JSXIdentifier") parts.unshift(current.name);
  return parts.join(".");
}

export function isIntrinsic(node: TSESTree.JSXOpeningElement) {
  return node.name.type === "JSXIdentifier" && /^[a-z]/.test(node.name.name);
}

export function getAttr(node: TSESTree.JSXOpeningElement, name: string): TSESTree.JSXAttribute | undefined {
  return node.attributes.find(
    (a): a is TSESTree.JSXAttribute => a.type === "JSXAttribute" && a.name.type === "JSXIdentifier" && a.name.name === name,
  );
}

/** 属性的静态字符串值；值是动态表达式时返回 undefined。没写值（布尔简写）时返回 "true"。 */
export function staticValue(attr: TSESTree.JSXAttribute | undefined): string | undefined {
  if (!attr) return undefined;
  const value = attr.value;
  if (value === null) return "true";
  if (value.type === "Literal") return String(value.value);
  if (value.type === "JSXExpressionContainer") {
    const expr = value.expression;
    if (expr.type === "Literal") return String(expr.value);
    if (expr.type === "TemplateLiteral" && expr.expressions.length === 0) return expr.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}

export function hasSpread(node: TSESTree.JSXOpeningElement) {
  return node.attributes.some((a) => a.type === "JSXSpreadAttribute");
}
