"use client";

import type { ReactNode } from "react";
import { createContext, useContext, useEffect, useState } from "react";

/**
 * 表单控件外观形态：
 * - `outline`：常规独立边框形态，适用于普通表单与工具栏；
 * - `inline`：无外框行内形态，融入设置行或移动端列表表单。
 */
export type ControlVariant = "outline" | "inline";

/** 容器可借此为内部受支持的表单控件提供默认外观形态；控件显式传入 `variant` 时始终优先。 */
export const ControlVariantContext = createContext<ControlVariant>("outline");

/** 容器可借此向内部控件传递当前行的可见标题，供移动底部弹层等场景复用。 */
export const ControlLabelContext = createContext<ReactNode>(undefined);

/** 容器可借此向内部控件传递当前行的补充说明，供移动底部弹层等场景复用。 */
export const ControlDescriptionContext = createContext<ReactNode>(undefined);

/**
 * 解析控件最终使用的外观形态：显式传入优先，其次继承自最近容器上下文。
 */
export function useControlVariant(variant?: ControlVariant): ControlVariant {
  const inherited = useContext(ControlVariantContext);
  return variant ?? inherited;
}

const NARROW_VIEWPORT_QUERY = "(max-width: 639px)";

/**
 * 监听视口是否处于窄屏（小于 640px）；服务端渲染与首次水合前返回 `false`，避免水合不一致。
 */
export function useNarrowViewport(enabled: boolean): boolean {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    if (!enabled || typeof window === "undefined" || typeof window.matchMedia !== "function") {
      setMatches(false);
      return;
    }
    const mql = window.matchMedia(NARROW_VIEWPORT_QUERY);
    const update = () => setMatches(mql.matches);
    update();
    mql.addEventListener("change", update);
    return () => mql.removeEventListener("change", update);
  }, [enabled]);
  return enabled && matches;
}
