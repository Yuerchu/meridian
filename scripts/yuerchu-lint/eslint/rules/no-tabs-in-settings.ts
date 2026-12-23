import type { TSESTree } from "@typescript-eslint/utils";
import { DESIGN } from "../../meta.ts";
import { defineRule, elementName } from "../define-rule.ts";

const SETTINGS_CONTAINERS = new Set(["SettingsGroup", "SettingsRow"]);
const TAB_LIKE_CONTROLS = new Set(["SegmentedControl", "Tabs", "TabList"]);

function inSettingsContainer(node: TSESTree.Node): boolean {
  for (let p = node.parent; p; p = p.parent) {
    if (p.type === "JSXElement" && SETTINGS_CONTAINERS.has(elementName(p.openingElement))) return true;
  }
  return false;
}

export default defineRule(
  {
    id: "ui/no-tabs-in-settings",
    description: "不建议在 SettingsGroup 或 SettingsRow 内使用 SegmentedControl / Tabs，窄屏移动端体验较差。",
    message:
      "不建议在 SettingsGroup / SettingsRow 中放置分段选择或标签页：移动端窄屏下选项容易挤压或横向滚动。请优先改用 Select（行内自动无框，窄屏可配 mobile=\"sheet\"）或 SettingsNavRow 下钻选择；确认仅用于极短选项时可单行豁免。",
    design: `${DESIGN} §7`,
    since: "0.2.0",
  },
  (_context, report) => ({
    JSXOpeningElement(node) {
      const name = elementName(node);
      if (!TAB_LIKE_CONTROLS.has(name)) return;
      if (inSettingsContainer(node)) {
        report(node, `在设置行或设置分组内使用了 <${name}>。`);
      }
    },
  }),
);
