import { A11Y, DESIGN } from "../../meta.ts";
import { defineRule, getAttr, staticValue } from "../define-rule.ts";

export default defineRule(
  {
    id: "ui/no-autocomplete-off",
    description: "禁止 autoComplete=\"off\"。",
    message:
      "不要关闭自动填充：浏览器和密码管理器靠它工作，而且登录框上 off 通常会被浏览器忽略。写明确的值，例如 username、current-password、new-password、one-time-code；输入 API 密钥或令牌请使用 PasswordField 的 autoComplete=\"secret\"。",
    design: `${DESIGN} §8 / ${A11Y} §2`,
    since: "0.1.0",
  },
  (_context, report) => ({
    JSXOpeningElement(node) {
      for (const name of ["autoComplete", "autocomplete"]) {
        const attr = getAttr(node, name);
        if (staticValue(attr) === "off" && attr) report(attr);
      }
    },
  }),
);
