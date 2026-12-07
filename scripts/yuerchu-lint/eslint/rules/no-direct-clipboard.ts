import { DESIGN } from "../../meta.ts";
import { defineRule } from "../define-rule.ts";

export default defineRule(
  {
    id: "ui/no-direct-clipboard",
    description: "复制用 lib/copy，不直接调用 navigator.clipboard。",
    message:
      "不要直接用 navigator.clipboard：非 HTTPS 页面（内网 http、部分 WebView）里它不存在，被拒绝时也会失败，失败还要提示用户。改成 lib/copy 的 useCopy（按钮状态 + 读屏播报）或 copyText（带 execCommand 回退）。",
    design: `${DESIGN} §8`,
    since: "0.1.0",
  },
  (_context, report) => ({
    MemberExpression(node) {
      if (
        node.object.type === "Identifier" &&
        node.object.name === "navigator" &&
        node.property.type === "Identifier" &&
        node.property.name === "clipboard"
      ) {
        report(node);
      }
    },
  }),
);
