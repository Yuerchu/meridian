import type { TSESLint } from "@typescript-eslint/utils";
import classnameUiPrefix from "./rules/classname-ui-prefix.ts";
import fieldLabel from "./rules/field-label.ts";
import iconButtonLabel from "./rules/icon-button-label.ts";
import imeComposingGuard from "./rules/ime-composing-guard.ts";
import noAutocompleteOff from "./rules/no-autocomplete-off.ts";
import noBlockPaste from "./rules/no-block-paste.ts";
import noAwaitInOptionalCall from "./rules/no-await-in-optional-call.ts";
import noDirectClipboard from "./rules/no-direct-clipboard.ts";
import noForwardRef from "./rules/no-forward-ref.ts";
import noHardcodedLocale from "./rules/no-hardcoded-locale.ts";
import noHardcodedText from "./rules/no-hardcoded-text.ts";
import noHiddenLiveRegion from "./rules/no-hidden-live-region.ts";
import noInlineLayout from "./rules/no-inline-layout.ts";
import noNamespaceCompound from "./rules/no-namespace-compound.ts";
import noNativeWidget from "./rules/no-native-widget.ts";
import noRawInteractive from "./rules/no-raw-interactive.ts";
import noRawTypography from "./rules/no-raw-typography.ts";
import noReducedMotionBranch from "./rules/no-reduced-motion-branch.ts";
import noTabsInSettings from "./rules/no-tabs-in-settings.ts";
import noTitleAttr from "./rules/no-title-attr.ts";
import otpSingleInput from "./rules/otp-single-input.ts";
import passwordNative from "./rules/password-native.ts";
import passwordRevealSafe from "./rules/password-reveal-safe.ts";
import svgAriaHidden from "./rules/svg-aria-hidden.ts";
import noZoomLock from "./rules/no-zoom-lock.ts";
import useClient from "./rules/use-client.ts";

/** 规则名（不含 ui/ 前缀）→ 规则。新增规则时在这里登记。 */
export const rules = {
  "classname-ui-prefix": classnameUiPrefix,
  "field-label": fieldLabel,
  "icon-button-label": iconButtonLabel,
  "ime-composing-guard": imeComposingGuard,
  "no-autocomplete-off": noAutocompleteOff,
  "no-block-paste": noBlockPaste,
  "no-await-in-optional-call": noAwaitInOptionalCall,
  "no-direct-clipboard": noDirectClipboard,
  "no-forward-ref": noForwardRef,
  "no-hardcoded-locale": noHardcodedLocale,
  "no-hardcoded-text": noHardcodedText,
  "no-hidden-live-region": noHiddenLiveRegion,
  "no-inline-layout": noInlineLayout,
  "no-namespace-compound": noNamespaceCompound,
  "no-native-widget": noNativeWidget,
  "no-raw-interactive": noRawInteractive,
  "no-raw-typography": noRawTypography,
  "no-reduced-motion-branch": noReducedMotionBranch,
  "no-tabs-in-settings": noTabsInSettings,
  "no-title-attr": noTitleAttr,
  "otp-single-input": otpSingleInput,
  "password-native": passwordNative,
  "password-reveal-safe": passwordRevealSafe,
  "svg-aria-hidden": svgAriaHidden,
  "no-zoom-lock": noZoomLock,
  "use-client": useClient,
};

const plugin = {
  meta: { name: "@yuerchu/lint" },
  rules: rules as unknown as Record<string, TSESLint.LooseRuleDefinition>,
};

const all = (names: (keyof typeof rules)[]) => Object.fromEntries(names.map((n) => [`ui/${n}`, "error" as const]));

/** 组件库内部（packages/ui/src）用：全部规则，除了按目录范围启用的规则；建议性质的门禁设为 warn */
export const uiRules: Record<string, "error" | "warn"> = {
  ...all(
    (Object.keys(rules) as (keyof typeof rules)[]).filter(
      (n) => n !== "use-client" && n !== "no-raw-typography" && n !== "no-inline-layout" && n !== "no-tabs-in-settings",
    ),
  ),
  "ui/no-tabs-in-settings": "warn",
};

/** 组件文件（components 和 lib 里的 .tsx）额外要求 "use client" */
export const componentFileRules = all(["use-client"]);

/** block 与模板文件（不含示例）禁止直接写裸标题和段落元素 */
export const blockTemplateRules = all(["no-raw-typography"]);

/** 示例文件（*.examples.tsx）禁止内联 flex / grid 布局 */
export const exampleFileRules = all(["no-inline-layout"]);

/** 使用组件库的业务项目：比组件库内部宽松，移动设置体验建议规则采用 warn 不强制阻断 */
export const appRules: Record<string, "error" | "warn"> = {
  ...all([
    "field-label",
    "ime-composing-guard",
    "no-title-attr",
    "no-autocomplete-off",
    "no-block-paste",
    "no-native-widget",
    "password-native",
    "password-reveal-safe",
    "otp-single-input",
    "icon-button-label",
    "no-zoom-lock",
  ]),
  "ui/no-tabs-in-settings": "warn",
};

export default plugin;
