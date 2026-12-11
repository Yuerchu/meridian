import blockLayout from "./rules/block-layout.ts";
import classNaming from "./rules/class-naming.ts";
import containerWidth from "./rules/container-width.ts";
import focusRing from "./rules/focus-ring.ts";
import fontToken from "./rules/font-token.ts";
import hoverNotDisabled from "./rules/hover-not-disabled.ts";
import inLayer from "./rules/in-layer.ts";
import knownToken from "./rules/known-token.ts";
import motionToken from "./rules/motion-token.ts";
import noBorderNone from "./rules/no-border-none.ts";
import noHoverGrow from "./rules/no-hover-grow.ts";
import noImportant from "./rules/no-important.ts";
import noLiteralColor from "./rules/no-literal-color.ts";
import noNegativeTracking from "./rules/no-negative-tracking.ts";
import noOutlineNone from "./rules/no-outline-none.ts";
import noPrimitiveToken from "./rules/no-primitive-token.ts";
import noReducedMotionQuery from "./rules/no-reduced-motion-query.ts";
import noVh from "./rules/no-vh.ts";
import radiusToken from "./rules/radius-token.ts";
import scrollbar from "./rules/scrollbar.ts";
import scrollbarGutter from "./rules/scrollbar-gutter.ts";
import scrollContainingBlock from "./rules/scroll-containing-block.ts";
import spacingToken from "./rules/spacing-token.ts";
import stateDataAttr from "./rules/state-data-attr.ts";
import zIndexToken from "./rules/z-index-token.ts";

/** 全部 CSS 规则。新增规则时在这里登记。 */
export const plugins = [
  blockLayout,
  classNaming,
  containerWidth,
  focusRing,
  fontToken,
  hoverNotDisabled,
  inLayer,
  knownToken,
  motionToken,
  noBorderNone,
  noHoverGrow,
  noImportant,
  noLiteralColor,
  noNegativeTracking,
  noOutlineNone,
  noPrimitiveToken,
  noReducedMotionQuery,
  noVh,
  radiusToken,
  scrollbar,
  scrollbarGutter,
  scrollContainingBlock,
  spacingToken,
  stateDataAttr,
  zIndexToken,
];

/** 组件 CSS 的规则集：全部开启（除仅用于 block 的 block-layout） */
export const componentRules = Object.fromEntries(plugins.filter((p) => p !== blockLayout).map((p) => [p.yuerchu.id, true]));

/** block 的样式（packages/ui/src/blocks）：组件的全部规则，再加上"只写布局"（BLOCKS.md §1） */
export const blockRules = { ...componentRules, [blockLayout.yuerchu.id]: true };

/** 使用组件库的业务项目 CSS 规则集：不要求 @layer components 与 block-layout，业务方可按需覆盖 class-naming 的 prefix 与 known-token 的 tokenFiles / external */
export const appCssRules = Object.fromEntries(
  plugins.filter((p) => p !== blockLayout && p !== inLayer).map((p) => [p.yuerchu.id, true]),
);

export default plugins;
