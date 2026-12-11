/**
 * 国家/地区名称、语言变体、时区与旗帜合规展示策略：
 * - `cn-mainland`：遵循中国大陆产品合规惯例（港澳台规范称谓、隐藏 `TW`/`XK` 独立旗帜、规避英文非规范时区名）
 * - `standard`：保持浏览器原生 CLDR 与 Unicode 原始展示
 */
export type RegionPolicy = "cn-mainland" | "standard";

/** `cn-mainland` 策略下不展示独立旗帜的两位地区代码。 */
export const CN_HIDDEN_FLAG_CODES: ReadonlySet<string> = new Set(["TW", "XK"]);

/** `cn-mainland` 策略下需要从表情面板中过滤的旗帜 emoji。 */
export const CN_HIDDEN_FLAG_EMOJIS: ReadonlySet<string> = new Set(["🇹🇼", "🇽🇰"]);
