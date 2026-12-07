import { DESIGN } from "../../meta.ts";
import { defineCssRule } from "../define-rule.ts";

/** block 的 CSS 允许写的属性：只管排布，不管外观 */
const LAYOUT = new Set([
  "display",
  "position",
  "inset",
  "top",
  "right",
  "bottom",
  "left",
  "box-sizing",
  "visibility",
  "isolation",
  "order",
  "overflow",
  "overflow-x",
  "overflow-y",
  "overscroll-behavior",
  "overscroll-behavior-x",
  "overscroll-behavior-y",
  "scrollbar-gutter",
  "container",
  "container-type",
  "container-name",
  "aspect-ratio",
  "object-fit",
  "object-position",
  "text-align",
  "text-wrap",
  // 长文字怎么折行（很长的邮箱、链接在窄屏下要能断开）：排版，不是外观
  "overflow-wrap",
  "word-break",
  "gap",
  "row-gap",
  "column-gap",
]);
const LAYOUT_PREFIX = /^(grid|flex|place-|align-|justify-|margin|padding|inset-|(min-|max-)?(width|height|inline-size|block-size))/;

export default defineCssRule(
  {
    id: "ui/css-block-layout",
    description: "block 和模板的 CSS 只写布局，不选中组件的类名，不写颜色、字号、圆角、阴影这类外观。",
    message:
      "block 只负责用哪些组件、怎么排（BLOCKS.md §1 单一事实来源）：CSS 里只写布局（display、grid / flex、gap、margin / padding、宽高、对齐、定位），选择器只用 block 自己的类名（.ui-block-<名称>；模板是 .ui-template-<名称>）。看着不对就改组件或 token，不要在 block 里补，否则组件改好了 block 也跟不上。",
    design: `docs/design/BLOCKS.md §1 / ${DESIGN} §6`,
    since: "0.3.0",
  },
  (root, report) => {
    // 模板（packages/ui/src/templates）的类名前缀是 ui-template-，block 是 ui-block-
    const own = /[\\/]templates[\\/]/.test(root.source?.input.file ?? "") ? "ui-template-" : "ui-block-";
    const what = own === "ui-template-" ? "模板" : "block";
    root.walkRules((rule) => {
      // @keyframes 里的帧选择器（from / 50%）不是类名
      if (rule.parent?.type === "atrule" && "name" in rule.parent && /keyframes$/.test(String(rule.parent.name))) return;
      for (const m of rule.selector.matchAll(/\.([\w-]+)/g)) {
        if (!m[1]!.startsWith(own)) report(rule, `选择器里有 .${m[1]}：${what}只能用自己的类名（.${own}<名称>），不能改组件或别处的样式。`);
      }
    });
    root.walkDecls((decl) => {
      const prop = decl.prop.toLowerCase();
      // block / 模板自己的变量（给子元素用的布局量）可以写
      if (prop.startsWith(`--${own}`)) return;
      if (LAYOUT.has(prop) || LAYOUT_PREFIX.test(prop)) return;
      report(decl, `${decl.prop} 不是布局属性：外观交给组件和 token。`, decl.prop);
    });
  },
);
