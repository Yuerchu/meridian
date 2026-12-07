import { A11Y, DESIGN } from "../../meta.ts";
import { defineRule, getAttr } from "../define-rule.ts";

export default defineRule(
  {
    id: "ui/no-block-paste",
    description: "禁止在 onPaste 里阻止粘贴。",
    message: "不要阻止粘贴：密码管理器和验证码自动填充都依赖粘贴，也违反 WCAG 3.3.8。需要处理粘贴内容时，修正内容即可，不要 preventDefault。",
    design: `${DESIGN} §8 / ${A11Y} §3.3`,
    since: "0.1.0",
  },
  (context, report) => ({
    JSXOpeningElement(node) {
      const attr = getAttr(node, "onPaste");
      if (attr && context.sourceCode.getText(attr).includes("preventDefault")) report(attr);
    },
  }),
);
