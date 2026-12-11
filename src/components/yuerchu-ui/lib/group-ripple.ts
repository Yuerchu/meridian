"use client";

import type { AnimationPlaybackControls } from "motion/react";
import { animate } from "motion/react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, RefObject } from "react";
import { useEffect, useRef } from "react";
import { useLocale } from "react-aria";
import { currentMotionTokens } from "./motion";

/** 相邻按钮被向外推开的最大位移（px） */
export const RIPPLE_PUSH_PX = 5;
/** 波纹沿相邻边框逐级传递的时间间隔（秒） */
export const RIPPLE_STEP_DELAY = 0.032;
/** 每隔一个按钮的位移衰减系数 */
const RIPPLE_DECAY = 0.54;
/** 轻触时至少保持推开的时间（ms），确保快速点击也能看到完整的推开与回弹 */
const MIN_KICK_MS = 110;

/**
 * 计算边框水波传递到第 `index` 个按钮时的横向位移与延迟。
 * `origin` 为被点击按钮的索引，`directionSign` 在 RTL 下为 `-1`，`scale` 在减弱动效模式下为 `0`。
 */
export function computeBorderRipple(index: number, origin: number, directionSign = 1, scale = 1): { offset: number; delay: number } {
  const dist = Math.abs(index - origin);
  if (dist === 0 || scale === 0) return { offset: 0, delay: 0 };
  const side = index > origin ? 1 : -1;
  return {
    offset: side * directionSign * RIPPLE_PUSH_PX * Math.pow(RIPPLE_DECAY, dist - 1) * scale,
    delay: (dist - 1) * RIPPLE_STEP_DELAY,
  };
}

/**
 * 为拼接按钮容器（`ButtonGroup`、`SplitButton`）提供点击时的边框推开水波动效：
 * 点击任意按钮时，相邻按钮沿共享边框向外推开并逐级衰减传递，松手后以弹簧回弹拼合；
 * 减弱动效模式下 `enterDistance` 为 `0`，自动跳过位移与形变。
 */
export function useGroupRipple(groupRef: RefObject<HTMLDivElement | null>, isDisabled?: boolean) {
  const { direction } = useLocale();
  const rtlSign = direction === "rtl" ? -1 : 1;

  const running = useRef<AnimationPlaybackControls[]>([]);
  const releaseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointerCleanup = useRef<(() => void) | null>(null);

  const stopAll = () => {
    if (releaseTimer.current !== null) {
      clearTimeout(releaseTimer.current);
      releaseTimer.current = null;
    }
    pointerCleanup.current?.();
    pointerCleanup.current = null;
    for (const ctrl of running.current) ctrl.stop();
    running.current = [];
  };

  useEffect(() => stopAll, []);

  const getButtons = () => {
    const el = groupRef.current;
    if (!el) return [];
    return Array.from(el.children).filter((child): child is HTMLElement => child instanceof HTMLElement && child.classList.contains("ui-button"));
  };

  const clearRippleAttrs = (buttons: HTMLElement[]) => {
    for (const btn of buttons) {
      btn.removeAttribute("data-ripple-origin");
      btn.removeAttribute("data-ripple-wave");
      btn.style.removeProperty("--ui-group-wave-delay");
    }
  };

  const settleBack = (origin: number) => {
    const buttons = getButtons();
    clearRippleAttrs(buttons);
    for (const ctrl of running.current) ctrl.stop();
    running.current = [];
    const tokens = currentMotionTokens();
    buttons.forEach((btn, idx) => {
      if (idx === origin) return;
      const dist = Math.abs(idx - origin);
      const ctrl = animate(btn, { x: 0 }, {
        ...tokens.springGesture,
        delay: (dist - 1) * 0.022,
      });
      running.current.push(ctrl);
    });
  };

  const triggerRipple = (target: EventTarget | null, autoRelease: boolean) => {
    if (isDisabled || !(target instanceof Element)) return;
    const clicked = target.closest<HTMLElement>(".ui-button");
    const buttons = getButtons();
    if (!clicked || clicked.hasAttribute("data-disabled") || clicked.hasAttribute("disabled")) return;
    const origin = buttons.indexOf(clicked);
    if (origin === -1 || buttons.length < 2) return;

    const tokens = currentMotionTokens();
    const scale = tokens.enterDistance / 4;
    if (scale === 0) return;

    stopAll();
    clearRippleAttrs(buttons);
    const pressedAt = performance.now();

    clicked.setAttribute("data-ripple-origin", "");
    buttons.forEach((btn, idx) => {
      if (idx === origin) return;
      const { offset, delay } = computeBorderRipple(idx, origin, rtlSign, scale);
      btn.setAttribute("data-ripple-wave", "");
      btn.style.setProperty("--ui-group-wave-delay", `${Math.round(delay * 1000)}ms`);
      const ctrl = animate(btn, { x: offset }, {
        duration: tokens.duration.instant,
        delay,
        ease: tokens.ease.enter,
      });
      running.current.push(ctrl);
    });

    const scheduleRelease = () => {
      pointerCleanup.current?.();
      pointerCleanup.current = null;
      const remain = Math.max(0, MIN_KICK_MS - (performance.now() - pressedAt));
      if (releaseTimer.current !== null) clearTimeout(releaseTimer.current);
      releaseTimer.current = setTimeout(() => {
        releaseTimer.current = null;
        settleBack(origin);
      }, remain);
    };

    if (autoRelease) {
      scheduleRelease();
    } else {
      const onUp = () => scheduleRelease();
      window.addEventListener("pointerup", onUp, { once: true });
      window.addEventListener("pointercancel", onUp, { once: true });
      pointerCleanup.current = () => {
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
      };
    }
  };

  const onPointerDownCapture = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    triggerRipple(e.target, false);
  };

  const onKeyDownCapture = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.repeat || (e.key !== "Enter" && e.key !== " ")) return;
    triggerRipple(e.target, true);
  };

  return { onPointerDownCapture, onKeyDownCapture };
}
