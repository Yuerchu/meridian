"use client";

/*
 * 拖动调整大小的弹性 SVG 把手（ResizablePanels 分隔条、Sidebar 宽度条、Table 列宽）：
 * - 平时透明，悬停、键盘聚焦或拖拽时在 160ms（--dur-fast）内浮现
 * - 用单个 SVG 二次贝塞尔曲线绘制竖向（或旋转 90° 的横向）圆头手柄
 * - 拖拽时由指针速度与越界张力经阻尼弹簧驱动控制点横向偏移（±14px 内）形成随动弯曲，松手回直
 * - 减弱动效下 motionTokens.enterDistance 为 0，弯曲自动关闭且无回弹（不写减弱动效 JS 分支）
 */
import type { MotionValue } from "motion/react";
import { motion, useMotionValue, useSpring, useTransform } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { useMotionTokens } from "../../lib/motion";

/** 拖过边界时的最大弹性延伸量（px） */
export const RUBBER_MAX_STRETCH = 18;
/** 指数阻尼衰减常数（px） */
export const RUBBER_DECAY = 36;
/** 常规尺寸手柄的最大弯曲偏移（px） */
export const MAX_BEND = 14;
/** 触发“拉久了微颤”的越界比例阈值（0~1） */
const STRAIN_THRESHOLD = 0.65;
/** 持续顶住边界多久后开始起振（ms） */
const STRAIN_DELAY_MS = 280;
/** 微颤从 0 渐入至满幅的时长（ms） */
const STRAIN_RAMP_MS = 520;

/** 拖动方向：start 是左（上），end 是右（下）。按屏幕方向，和文字方向无关 */
export type GripDirection = "start" | "end";

/**
 * 1. 仅对超出上下限的位移施加指数阻尼，范围内部 1:1 跟手。
 */
export function rubberClamp(raw: number, min: number, max: number, maxStretch = RUBBER_MAX_STRETCH): number {
  const bounded = Math.max(min, Math.min(max, raw));
  const excess = raw - bounded;
  if (excess === 0 || maxStretch === 0) return bounded;
  return bounded + Math.sign(excess) * maxStretch * (1 - Math.exp(-Math.abs(excess) / RUBBER_DECAY));
}

/**
 * 归一化的越界阻尼比例（-1~1），供 CSS 乘以 `--ui-*-stretch`（标准模式 18px，减弱动效模式 0px）。
 */
export function rubberOverdragRatio(excess: number): number {
  if (excess === 0) return 0;
  return Math.sign(excess) * (1 - Math.exp(-Math.abs(excess) / RUBBER_DECAY));
}

/**
 * 2. 用二次贝塞尔中点偏移表达拖拽速度弯曲。
 */
export function buildBendHandlePath(centerX: number, bend: number, length = 60, midY = 44): string {
  const y0 = midY - length / 2;
  const y1 = midY + length / 2;
  const cx = centerX + bend * 1.4;
  return `M ${centerX} ${y0} Q ${cx.toFixed(2)} ${midY} ${centerX} ${y1}`;
}

/**
 * 3. 拉满边界持续不松手时的弦腹微颤：先延迟 280ms，再在 520ms 内以非周期复合波渐入。
 */
export function computeStrainTremor(elapsedMs: number, intensity: number, maxAmp = 1.6): number {
  if (elapsedMs <= STRAIN_DELAY_MS || intensity <= 0 || maxAmp <= 0) return 0;
  const t = elapsedMs - STRAIN_DELAY_MS;
  const progress = Math.min(1, t / STRAIN_RAMP_MS);
  const envelope = progress * progress * Math.min(1, intensity);
  const wave = Math.sin(t * 0.044) * 0.65 + Math.sin(t * 0.073 + 1.3) * 0.35;
  const breath = 0.78 + 0.22 * Math.sin(t * 0.015);
  return wave * breath * envelope * maxAmp;
}

const clampBend = (n: number, max: number) => Math.max(-max, Math.min(max, n));

/** 拖动期间记下最近一次移动的方向（指针移动或方向键），不拖时为 undefined */
export function useGripDirection(active: boolean, orientation: "horizontal" | "vertical" = "horizontal"): GripDirection | undefined {
  const [direction, setDirection] = useState<GripDirection>();
  useEffect(() => {
    if (!active) {
      setDirection(undefined);
      return;
    }
    const horizontal = orientation === "horizontal";
    let lastPos: number | null = null;
    const onMove = (e: PointerEvent) => {
      const pos = horizontal ? e.clientX : e.clientY;
      const d = lastPos === null ? (horizontal ? e.movementX : e.movementY) : pos - lastPos;
      lastPos = pos;
      if (d) setDirection(d < 0 ? "start" : "end");
    };
    const onKey = (e: KeyboardEvent) => {
      const back = horizontal ? "ArrowLeft" : "ArrowUp";
      const forward = horizontal ? "ArrowRight" : "ArrowDown";
      if (e.key === back) setDirection("start");
      else if (e.key === forward) setDirection("end");
    };
    document.addEventListener("pointermove", onMove, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointermove", onMove, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [active, orientation]);
  return direction;
}

const GEOMETRY = {
  md: { width: 44, height: 88, centerX: 22, midY: 44, length: 60, strokeWidth: 4, maxBend: MAX_BEND, tremorAmp: 1.6 },
  sm: { width: 28, height: 32, centerX: 14, midY: 16, length: 20, strokeWidth: 3, maxBend: 6, tremorAmp: 0.6 },
} as const;

export interface ResizeGripProps {
  /** 显示手柄（悬停、键盘聚焦或拖拽时）。 */
  isVisible?: boolean;
  /** 正在拖动（或键盘调整中）。 */
  isActive?: boolean;
  /** 正在指针拖拽（驱动速度弯曲与松手回直）；未传时跟随 `isActive`。 */
  isDragging?: boolean;
  /** 键盘焦点在把手上：绘制焦点环（用于 Table 列宽这类焦点在隐藏输入框上的场景）。 */
  isFocusVisible?: boolean;
  /** 最近一次拖动的方向。 */
  direction?: GripDirection;
  /** 已经到头的那一边。 */
  limit?: GripDirection;
  /** 实时越界阻尼比例（-1~1 的 MotionValue），拖出边界时给手柄附加张力弯曲。 */
  overdrag?: MotionValue<number>;
  /** 分栏方向：`horizontal` 为左右分栏（竖向手柄），`vertical` 为上下分栏（横向手柄）。 */
  orientation?: "horizontal" | "vertical";
  /** 手柄尺寸：`md` 用于分栏与侧栏，`sm` 用于表格列头。 */
  size?: "md" | "sm";
}

export function ResizeGrip({
  isVisible,
  isActive,
  isDragging,
  isFocusVisible,
  direction,
  limit,
  overdrag,
  orientation = "horizontal",
  size = "md",
}: ResizeGripProps) {
  const dragging = isDragging ?? Boolean(isActive);
  const blocked = Boolean(isActive) && direction != null && direction === limit;
  const geom = GEOMETRY[size];

  // 动效倍率：标准模式 enterDistance = 4 → 1；减弱动效模式 enterDistance = 0 → 0（不写减弱动效 JS 分支）
  const motionTokens = useMotionTokens();
  const motionScale = motionTokens.enterDistance / 4;

  const rawBend = useMotionValue(0);
  const smoothBend = useSpring(rawBend, { stiffness: 320, damping: 22, mass: 0.75 });
  const tremor = useMotionValue(0);
  const path = useTransform([smoothBend, tremor], ([b = 0, tr = 0]: number[]) =>
    buildBendHandlePath(geom.centerX, (b + tr) * motionScale, geom.length, geom.midY),
  );
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (motionScale === 0) {
      rawBend.jump(0);
      smoothBend.jump(0);
      tremor.jump(0);
    }
  }, [motionScale, rawBend, smoothBend, tremor]);

  // 持续顶住边界不松手时，延迟 280ms 后启动弦腹微颤，松手或退回边界内立即停止
  useEffect(() => {
    if (!dragging || !overdrag || motionScale === 0) {
      tremor.set(0);
      return;
    }
    let rafId: number | null = null;
    let strainStart: number | null = null;

    const stop = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      strainStart = null;
      tremor.set(0);
    };

    const tick = (now: number) => {
      const ratio = Math.abs(overdrag.get());
      if (ratio < STRAIN_THRESHOLD) {
        stop();
        return;
      }
      if (strainStart === null) strainStart = now;
      const intensity = (ratio - STRAIN_THRESHOLD) / (1 - STRAIN_THRESHOLD);
      tremor.set(computeStrainTremor(now - strainStart, intensity, geom.tremorAmp));
      rafId = requestAnimationFrame(tick);
    };

    const maybeStart = (val: number) => {
      if (Math.abs(val) >= STRAIN_THRESHOLD) {
        if (rafId === null) rafId = requestAnimationFrame(tick);
      } else {
        stop();
      }
    };

    maybeStart(overdrag.get());
    const unsub = overdrag.on("change", maybeStart);
    return () => {
      unsub();
      stop();
    };
  }, [dragging, overdrag, motionScale, geom.tremorAmp, tremor]);

  useEffect(() => {
    const clearIdle = () => {
      if (idleTimer.current !== null) {
        clearTimeout(idleTimer.current);
        idleTimer.current = null;
      }
    };
    if (!dragging || motionScale === 0) {
      clearIdle();
      rawBend.set(0);
      return;
    }
    const horizontal = orientation === "horizontal";
    let lastPos: number | null = null;
    let lastTime = performance.now();

    const restingBend = () => (overdrag ? overdrag.get() * geom.maxBend * 0.85 : 0);

    const onMove = (e: PointerEvent) => {
      const now = performance.now();
      const pos = horizontal ? e.clientX : e.clientY;
      const delta = lastPos === null ? (horizontal ? e.movementX : e.movementY) : pos - lastPos;
      const dt = Math.max(now - lastTime, 8);
      lastPos = pos;
      lastTime = now;

      const velocity = delta / dt;
      const velocityBend = clampBend(velocity * 10, geom.maxBend);
      const target = clampBend(velocityBend + restingBend(), geom.maxBend);
      rawBend.set(target);

      clearIdle();
      idleTimer.current = setTimeout(() => {
        rawBend.set(clampBend(restingBend(), geom.maxBend));
      }, 90);
    };

    const onRelease = () => {
      clearIdle();
      rawBend.set(0);
    };

    document.addEventListener("pointermove", onMove, true);
    document.addEventListener("pointerup", onRelease, true);
    document.addEventListener("pointercancel", onRelease, true);
    return () => {
      clearIdle();
      document.removeEventListener("pointermove", onMove, true);
      document.removeEventListener("pointerup", onRelease, true);
      document.removeEventListener("pointercancel", onRelease, true);
      rawBend.set(0);
    };
  }, [dragging, orientation, geom.maxBend, motionScale, overdrag, rawBend]);

  return (
    <span
      aria-hidden="true"
      className="ui-resize-grip"
      data-orientation={orientation}
      data-size={size}
      data-visible={isVisible || isActive || dragging || undefined}
      data-active={dragging || (isActive && direction != null) || undefined}
      data-direction={direction}
      data-blocked={blocked || undefined}
      data-focus-visible={isFocusVisible || undefined}
    >
      <svg
        aria-hidden="true"
        className="ui-resize-grip__svg"
        width={geom.width}
        height={geom.height}
        viewBox={`0 0 ${geom.width} ${geom.height}`}
        fill="none"
      >
        <motion.path
          className="ui-resize-grip__path"
          d={path}
          strokeWidth={geom.strokeWidth}
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}
