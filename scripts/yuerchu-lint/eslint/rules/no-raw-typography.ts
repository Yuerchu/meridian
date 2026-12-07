import { defineRule, elementName, isIntrinsic } from "../define-rule.ts";

const RAW_TYPOGRAPHY = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "p"]);

export default defineRule(
  {
    id: "ui/no-raw-typography",
    description: "block 和模板里禁止直接使用原生标题和段落元素，统一用 Heading 与 Text 拿字号。",
    message:
      "block 和模板的 CSS 不允许写字号与文字颜色，直接写裸 <h1-h6> 或 <p> 会丢失排版层级。请改用 Heading、Text、PageHeader 或 SectionHeading。",
    design: "docs/design/BLOCKS.md §1",
    since: "0.2.0",
  },
  (_context, report) => ({
    JSXOpeningElement(node) {
      if (!isIntrinsic(node)) return;
      const name = elementName(node);
      if (RAW_TYPOGRAPHY.has(name)) {
        report(node, `发现 <${name}>。`);
      }
    },
  }),
);
