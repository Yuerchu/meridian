import { DESIGN } from "../../meta.ts";
import { defineRule, elementName, getAttr, staticValue } from "../define-rule.ts";

const LIVE_ROLES = new Set(["status", "alert", "log"]);

export default defineRule(
  {
    id: "ui/no-hidden-live-region",
    description: "读屏播报用 lib/announce，不在组件里放隐藏的 role=\"status\" / aria-live。",
    message:
      "不要用隐藏的 status / aria-live 区域播报：同一句话说两次时文字没变化，第二次读屏不会读；对话框打开时外面的区域也读不出来。改成 import { announce } from \"../../lib/announce\"，在事件里 announce(\"已复制\")。看得见的状态文字（例如\"谢谢反馈\"）可以用 role=\"status\"。",
    design: `${DESIGN} §8`,
    since: "0.1.0",
  },
  (_context, report) => ({
    JSXOpeningElement(node) {
      if (elementName(node) !== "VisuallyHidden") return;
      const role = staticValue(getAttr(node, "role"));
      const live = getAttr(node, "aria-live");
      if ((role && LIVE_ROLES.has(role)) || live) report(node);
    },
  }),
);
