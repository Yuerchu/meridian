"use client";

import { useMotionValue } from "motion/react";
import type { PointerEvent as ReactPointerEvent, ReactNode, Ref } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { mergeProps, mergeRefs, useFocusRing, useHover, useKeyboard, useMove, usePress } from "react-aria";
import type { GripDirection } from "./resize-grip";
import { ResizeGrip, rubberOverdragRatio, useGripDirection } from "./resize-grip";
import { useStrings } from "../../lib/i18n";
import { resizablePanelsStrings } from "./resizable-panels.strings";
import "./resizable-panels.css";

/**
 * 支持通过拖拽或键盘调节两块相邻区域尺寸比例的分栏容器，适用于左右双栏或上下分栏布局。
 *
 * @packageDocumentation
 * @category 布局
 * @status 实验中
 */

/** 键盘每按一下调整多少（百分比） */
const STEP = 5;

/**
 * 面板尺寸边界：数字表示百分比（`0`–`100`）；字符串支持像素（如 `"240px"`）、`rem`（如 `"15rem"`）或百分比（如 `"30%"`）。
 * 传入负值像素、负 `rem` 或负百分比（如 `"-240px"`）表示从另一侧面板保留的最小空间。
 */
export type PanelSizeLimit = number | `${number}px` | `${number}rem` | `${number}%`;

export interface ResizablePanelsProps {
  /** 需要分栏展示的两块内容，按顺序对应左/右或上/下两块面板。 */
  children: [ReactNode, ReactNode];
  /**
   * 分栏排列方向；`horizontal` 为左右并排，`vertical` 为上下排列。
   * @default "horizontal"
   */
  orientation?: "horizontal" | "vertical";
  /**
   * 第一块面板的初始比例（百分比），双击分隔条会重置为该值。
   * @default 50
   */
  defaultSize?: number;
  /** 第一块面板的受控比例（百分比）。 */
  size?: number;
  /** 面板比例变化时触发的回调函数。 */
  onSizeChange?: (size: number) => void;
  /**
   * 第一块面板允许缩小的最小尺寸；数字按百分比处理，也支持 `"240px"`、`"15rem"`、`"20%"` 等字符串。
   * @default 15
   */
  minSize?: PanelSizeLimit;
  /**
   * 第一块面板允许扩展的最大尺寸；数字按百分比处理，也支持 `"480px"`、`"30rem"`、`"80%"` 或负值（如 `"-240px"` 为第二块面板保留最小空间）。
   * @default 85
   */
  maxSize?: PanelSizeLimit;
  /** 用于持久化面板比例的 `localStorage` 键名，传入后会在本地保存并在下次打开时自动恢复。 */
  storageKey?: string;
  /**
   * 分隔条的无障碍名称，用于说明当前调节的目标区域。
   * @default "调整大小"（英文界面 "Resize"）
   */
  "aria-label"?: string;
  /** 自定义类名。 */
  className?: string;
  /** 指向根容器元素的 ref。 */
  ref?: Ref<HTMLDivElement>;
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

type ParsedLimit = { unit: "%" | "px" | "rem"; value: number };

const SIZE_LIMIT_RE = /^(-?\d+(?:\.\d+)?)(px|rem|%)$/;

function parseLimit(input: PanelSizeLimit, fallback: number): ParsedLimit {
  if (typeof input === "number") {
    return { unit: "%", value: Number.isFinite(input) ? input : fallback };
  }
  const match = SIZE_LIMIT_RE.exec(input.trim());
  if (!match) return { unit: "%", value: fallback };
  const value = Number(match[1]);
  const unit = match[2] as "%" | "px" | "rem";
  return { unit, value: Number.isFinite(value) ? value : fallback };
}

function limitToCss(limit: ParsedLimit): string {
  if (limit.unit === "%") {
    const pct = limit.value < 0 ? clamp(100 + limit.value, 0, 100) : clamp(limit.value, 0, 100);
    return `${pct}%`;
  }
  if (limit.value < 0) {
    return `max(0px, calc(100% - ${Math.abs(limit.value)}${limit.unit}))`;
  }
  return `min(${limit.value}${limit.unit}, 100%)`;
}

function resolveBounds(
  minLimit: ParsedLimit,
  maxLimit: ParsedLimit,
  containerSize: number,
  rootFontSize: number,
): [number, number] {
  const toPct = (limit: ParsedLimit, fallback: number): number => {
    if (limit.unit === "%") {
      return limit.value < 0 ? clamp(100 + limit.value, 0, 100) : clamp(limit.value, 0, 100);
    }
    if (containerSize <= 0) return fallback;
    const px = limit.unit === "rem" ? limit.value * rootFontSize : limit.value;
    const resolvedPx = px < 0 ? containerSize + px : px;
    return clamp((resolvedPx / containerSize) * 100, 0, 100);
  };
  const minPct = Math.min(100, Math.ceil(toPct(minLimit, 0) * 10) / 10);
  const maxPct = Math.max(minPct, Math.floor(toPct(maxLimit, 100) * 10) / 10);
  return [minPct, maxPct];
}

function readRootFontSize(): number {
  if (typeof window === "undefined") return 16;
  const size = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(size) && size > 0 ? size : 16;
}

function readStored(key: string | undefined): number | undefined {
  if (!key) return undefined;
  try {
    const v = Number(localStorage.getItem(key));
    return Number.isFinite(v) && v > 0 ? v : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 包含两块可调节面板的容器组件，支持指针拖拽、键盘微调（每次 5%）、Home/End 跳至极值、Enter 折叠恢复以及双击重置为默认比例。
 */
export function ResizablePanels({
  children,
  orientation = "horizontal",
  defaultSize = 50,
  size,
  onSizeChange,
  minSize = 15,
  maxSize = 85,
  storageKey,
  "aria-label": ariaLabelProp,
  className,
  ref,
}: ResizablePanelsProps) {
  const t = useStrings(resizablePanelsStrings);
  const ariaLabel = ariaLabelProp === undefined ? t.label : ariaLabelProp;
  const [own, setOwn] = useState(defaultSize);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const firstId = useId();
  const beforeCollapse = useRef<number | null>(null);
  const horizontal = orientation === "horizontal";

  const parsedMin = parseLimit(minSize, 15);
  const parsedMax = parseLimit(maxSize, 85);
  const needsMeasure = parsedMin.unit !== "%" || parsedMax.unit !== "%";
  const [metrics, setMetrics] = useState({ containerSize: 0, rootFontSize: 16 });

  useEffect(() => {
    if (!needsMeasure) return;
    const el = containerRef.current;
    if (!el) return;
    const update = (measured?: number) => {
      const nextSize = measured ?? (horizontal ? el.clientWidth : el.clientHeight);
      const nextFont = readRootFontSize();
      setMetrics((prev) =>
        prev.containerSize === nextSize && prev.rootFontSize === nextFont
          ? prev
          : { containerSize: nextSize, rootFontSize: nextFont },
      );
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      const measured = rect ? (horizontal ? rect.width : rect.height) : undefined;
      update(measured && measured > 0 ? measured : undefined);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [needsMeasure, horizontal]);

  const [effectiveMin, effectiveMax] = resolveBounds(parsedMin, parsedMax, metrics.containerSize, metrics.rootFontSize);
  const current = clamp(size ?? own, effectiveMin, effectiveMax);

  // 挂载后再读存下的大小：服务端不知道，先用默认值渲染，避免水合不一致
  useEffect(() => {
    const stored = readStored(storageKey);
    if (stored !== undefined && size === undefined) setOwn(clamp(stored, 0, 100));
  }, [storageKey, size]);

  const setWithBounds = (next: number, minBound: number, maxBound: number) => {
    const v = Math.round(clamp(next, minBound, maxBound) * 10) / 10;
    if (size === undefined) setOwn(v);
    onSizeChange?.(v);
    if (storageKey) {
      try {
        localStorage.setItem(storageKey, String(v));
      } catch {
        // 存不了（隐私模式等）就算了
      }
    }
  };
  const set = (next: number) => setWithBounds(next, effectiveMin, effectiveMax);

  // 拖动：useMove 给出像素的位移，按容器大小换算成百分比；键盘方向键也走这里（每次 STEP）
  const start = useRef(current);
  const moved = useRef(0);
  // 双击（两次按下没有移动、间隔不到 300 毫秒）回到默认大小
  const lastTap = useRef(0);
  const [isDragging, setDragging] = useState(false);
  // 拖到最小 / 最大还往外拖：仅对超出部分施加指数阻尼 bounded + sign(excess) * 18 * (1 - exp(-|excess| / 36))，松手弹簧回弹。
  // 越界比例写进 --ui-resizable-over（-1~1），乘以 CSS 的 --ui-resizable-stretch（标准 18px，减弱动效为 0px）。
  const [overSide, setOverSide] = useState<GripDirection>();
  const overdragValue = useMotionValue(0);
  const stretch = (px: number) => {
    const el = containerRef.current;
    if (!el) return;
    const ratio = rubberOverdragRatio(px);
    overdragValue.set(ratio);
    if (ratio === 0) el.style.removeProperty("--ui-resizable-over");
    else el.style.setProperty("--ui-resizable-over", ratio.toFixed(4));
    setOverSide(px === 0 ? undefined : px < 0 ? "start" : "end");
  };
  const { moveProps } = useMove({
    onMoveStart(e) {
      start.current = current;
      moved.current = 0;
      containerRef.current?.removeAttribute("data-settling");
      if (e.pointerType !== "keyboard") setDragging(true);
    },
    onMoveEnd() {
      setDragging(false);
      const el = containerRef.current;
      if (!el?.style.getPropertyValue("--ui-resizable-over")) return;
      // 弹回：只在这一下给大小加过渡（data-settling），过渡结束后去掉；平时改大小（键盘、双击、读到存下的大小）不加过渡。
      // 要先加上再清越界量，所以直接改属性，不走渲染
      el.setAttribute("data-settling", "");
      stretch(0);
      // 减弱动效时没有过渡（不会有 transitionend）：直接去掉
      if (!parseFloat(getComputedStyle(el).transitionDuration)) el.removeAttribute("data-settling");
    },

    onMove(e) {
      const el = containerRef.current;
      if (!el) return;
      const delta = horizontal ? e.deltaX : e.deltaY;
      if (e.pointerType === "keyboard") {
        // 只认这个方向的方向键（左右分栏时上下键不管用）
        if (delta === 0) return;
        set(current + Math.sign(delta) * STEP);
        return;
      }
      moved.current += delta;
      const total = horizontal ? el.clientWidth : el.clientHeight;
      if (total <= 0) return;
      const [liveMin, liveMax] = needsMeasure
        ? resolveBounds(parsedMin, parsedMax, total, readRootFontSize())
        : [effectiveMin, effectiveMax];
      const wanted = start.current + (moved.current / total) * 100;
      setWithBounds(wanted, liveMin, liveMax);
      stretch(((wanted - clamp(wanted, liveMin, liveMax)) / 100) * total);
    },
  });
  const { keyboardProps } = useKeyboard({
    onKeyDown(e) {
      if (e.key === "Home") set(effectiveMin);
      else if (e.key === "End") set(effectiveMax);
      else if (e.key === "Enter") {
        // 折叠到最小；再按一次恢复
        if (beforeCollapse.current !== null && current <= effectiveMin) {
          set(beforeCollapse.current);
          beforeCollapse.current = null;
        } else {
          beforeCollapse.current = current;
          set(effectiveMin);
        }
      } else e.continuePropagation();
    },
  });
  const { focusProps, isFocusVisible } = useFocusRing();
  // 键盘调整时也显示箭头：聚焦期间按方向键算作在拖
  // 拖过头期间方向就是越界的那一边：手抖着往回挪一两个像素，指针还在界外，不算掉头
  const moving = useGripDirection(isDragging || isFocusVisible, orientation);
  const direction = overSide ?? moving;
  const limit = current <= effectiveMin ? "start" : current >= effectiveMax ? "end" : undefined;
  const { hoverProps, isHovered } = useHover({});
  // 只按下、没拖动的点击（useMove 不会触发）
  const { pressProps } = usePress({
    onPress(e) {
      if (e.pointerType === "keyboard") return;
      const now = performance.now();
      if (now - lastTap.current < 300) {
        set(defaultSize);
        lastTap.current = 0;
      } else lastTap.current = now;
    },
  });

  const capturePointer = {
    onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // 合成事件或无活动 pointerId 时忽略
      }
    },
  };

  // 第一块的大小：CSS clamp 保证首屏和窗口缩放时同步守住 px / rem 边界，再加上拖过头时多走的那一段
  const clampedTrack = needsMeasure ? `clamp(${limitToCss(parsedMin)}, ${current}%, ${limitToCss(parsedMax)})` : `${current}%`;
  const first = `calc(${clampedTrack} + var(--ui-resizable-over, 0) * var(--ui-resizable-stretch))`;
  return (
    <div
      ref={mergeRefs(ref, containerRef)}
      className={className ? `ui-resizable ${className}` : "ui-resizable"}
      data-orientation={orientation}
      style={{ gridTemplateColumns: horizontal ? `${first} auto minmax(0, 1fr)` : undefined, gridTemplateRows: horizontal ? undefined : `${first} auto minmax(0, 1fr)` }}
      onTransitionEnd={(e) => {
        if (e.target === e.currentTarget) e.currentTarget.removeAttribute("data-settling");
      }}
    >
      <div id={firstId} className="ui-resizable__panel">
        {children[0]}
      </div>
      <div
        {...mergeProps(capturePointer, moveProps, pressProps, keyboardProps, focusProps, hoverProps)}
        role="separator"
        tabIndex={0}
        aria-label={ariaLabel}
        aria-orientation={horizontal ? "vertical" : "horizontal"}
        aria-controls={firstId}
        aria-valuenow={Math.round(current)}
        aria-valuemin={Math.round(effectiveMin)}
        aria-valuemax={Math.round(effectiveMax)}
        className="ui-resizable__handle"
        data-focus-visible={isFocusVisible || undefined}
        data-hovered={isHovered || undefined}
        data-resizing={isDragging || undefined}
      >
        <ResizeGrip
          isVisible={isHovered || isFocusVisible}
          isActive={isDragging || isFocusVisible}
          isDragging={isDragging}
          direction={direction}
          limit={limit}
          overdrag={overdragValue}
          orientation={orientation}
        />
      </div>
      <div className="ui-resizable__panel">{children[1]}</div>
    </div>
  );
}
