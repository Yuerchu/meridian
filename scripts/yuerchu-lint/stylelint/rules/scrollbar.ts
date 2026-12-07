import { A11Y, DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

export default defineCssRule(
  {
    id: "ui/css-scrollbar",
    description: "不要自己设置滚动条样式，用全站统一的滚动条。",
    message:
      "滚动条样式只在 base.css 定义一次（细滚动条 + --scrollbar-thumb），所有 overflow: auto / scroll 的容器自动使用。不要写 scrollbar-width、scrollbar-color 或 ::-webkit-scrollbar：改回浏览器默认样式或另起一套都会不一致；隐藏滚动条（scrollbar-width: none）会让鼠标用户发现不了这里能滚动。页面里需要一块固定高度的滚动区域时用 ScrollArea。",
    design: `${DESIGN} §6.5 / ${A11Y} §2`,
    since: "0.1.0",
  },
  (root, report) => {
    root.walkDecls(/^scrollbar-(width|color)$/, (decl) => report(decl));
    root.walkRules((rule) => {
      if (rule.selector.includes("::-webkit-scrollbar")) report(rule);
    });
  },
);
