/*
 * 每条规则的元数据。规则清单页面和 CHECKS.md 的表格都由这里生成，不要另外手写。
 *
 * message 是写给人和 AI 看的：必须同时说清"为什么不行、应该怎么写"。
 * design 指向它执行的规范章节，报错时会附在信息末尾。
 */
export interface RuleMeta {
  /** 规则 ID，格式 ui/<名称> 或 ui/css-<名称> */
  id: string;
  /** 一句话说明这条规则检查什么 */
  description: string;
  /** 报错信息：为什么不行 + 应该怎么写 */
  message: string;
  /** 依据的规范章节 */
  design: string;
  /** 首次加入的版本 */
  since: string;
}

export function formatMessage(meta: RuleMeta, extra?: string) {
  return `${meta.message}${extra ? ` ${extra}` : ""}（${meta.id}，依据 ${meta.design}）`;
}

export const DESIGN = "docs/design/DESIGN.md";
export const A11Y = "docs/design/A11Y.md";
