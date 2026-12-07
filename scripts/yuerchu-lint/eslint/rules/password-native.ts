import { A11Y, DESIGN } from "../../meta.ts";
import { defineRule, elementName, getAttr, staticValue } from "../define-rule.ts";

export default defineRule(
  {
    id: "ui/password-native",
    description: "密码输入必须是原生 type=\"password\"，禁止用可编辑 div 模拟输入框。",
    message:
      "密码必须用原生 <input type=\"password\">（React Aria 的 Input）：它会关闭输入法、让读屏只读“星号”、让密码管理器识别、禁止复制。不要用 contenteditable 或 role=\"textbox\" 模拟输入框。",
    design: `${DESIGN} §8 / ${A11Y} §3`,
    since: "0.1.0",
  },
  (_context, report) => ({
    JSXOpeningElement(node) {
      const editable = getAttr(node, "contentEditable");
      if (editable && staticValue(editable) !== "false") report(editable);

      const role = getAttr(node, "role");
      if (staticValue(role) === "textbox" && role) report(role);

      const autoComplete = staticValue(getAttr(node, "autoComplete"));
      // PasswordField 内部固定是 type="password"，不需要（也不接受）type
      if ((autoComplete === "current-password" || autoComplete === "new-password") && elementName(node) !== "PasswordField") {
        const typeAttr = getAttr(node, "type");
        const type = staticValue(typeAttr);
        // type 是动态表达式（比如显示/隐藏切换）时放行，由 ui/password-reveal-safe 另行检查
        if (!typeAttr || (type !== undefined && type !== "password")) report(node, "带密码 autoComplete 的输入框 type 不是 password。");
      }
    },
  }),
);
