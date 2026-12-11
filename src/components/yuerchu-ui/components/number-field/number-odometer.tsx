"use client";

import { AnimatePresence, animate, motion, useMotionValue, useTransform, type MotionValue, type Variants } from "motion/react";
import { useLayoutEffect, useMemo, useRef } from "react";
import { useMotionTokens, type MotionTokens } from "../../lib/motion";

export type FormattedPart = { key: string; digit: number } | { key: string; text: string };

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

/** 越过边界时的橡皮筋阻尼：继续拖动增幅递减，总位移不超过 `limit` 像素。 */
export function rubber(distance: number, limit = 10): number {
  if (distance === 0) return 0;
  return Math.sign(distance) * (1 - 1 / ((Math.abs(distance) * 0.55) / limit + 1)) * limit;
}

/**
 * 把格式化后的数值按“数位”拆列（个位始终是 `i0`、十位始终是 `i1`），
 * 这样 9 → 10 时只打开新的十位列，个位原地从 9 滚到 0。
 */
export function partsOf(value: number, format: Intl.NumberFormat): FormattedPart[] {
  const safe = Object.is(value, -0) ? 0 : value;
  const parts = format.formatToParts(safe);
  let place = parts.reduce((count, part) => count + (part.type === "integer" ? part.value.length : 0), 0);
  let fraction = 0;
  return parts.flatMap((part, index): FormattedPart[] => {
    if (part.type === "integer") {
      return [...part.value].map((char) => {
        const key = `i${--place}`;
        return char >= "0" && char <= "9" ? { key, digit: Number(char) } : { key, text: char };
      });
    }
    if (part.type === "fraction") {
      return [...part.value].map((char) => {
        const key = `f${fraction++}`;
        return char >= "0" && char <= "9" ? { key, digit: Number(char) } : { key, text: char };
      });
    }
    const key =
      part.type === "group"
        ? `g${place}`
        : part.type === "decimal"
          ? "d"
          : part.type === "minusSign"
            ? "m"
            : part.type === "plusSign"
              ? "p"
              : part.type === "currency"
                ? "cur"
                : part.type === "percentSign"
                  ? "pct"
                  : part.type === "unit"
                    ? "unit"
                    : `${part.type}${index}`;
    return [{ key, text: part.value }];
  });
}

function createSlotVariants(m: MotionTokens): Variants {
  const enterScale = 1 - (1 - m.swapScale) * 0.75;
  return {
    enter: (direction: number) => ({
      width: 0,
      scale: enterScale,
      opacity: 0,
      y: direction * m.swapDistance,
      filter: `blur(${m.swapBlur}px)`,
    }),
    center: {
      width: "auto",
      scale: 1,
      opacity: 1,
      y: 0,
      filter: "blur(0px)",
      transitionEnd: { filter: "none" },
      transition: {
        width: m.spring,
        scale: m.spring,
        opacity: m.spring,
        y: m.spring,
        filter: { duration: m.duration.standard, ease: m.ease.standard },
      },
    },
    exit: (direction: number) => ({
      width: 0,
      scale: enterScale,
      opacity: 0,
      y: -direction * m.swapDistance,
      filter: `blur(${m.swapBlur}px)`,
      transition: {
        width: m.spring,
        scale: m.spring,
        y: { duration: m.duration.fast, ease: m.ease.standard },
        opacity: { duration: m.duration.instant },
        filter: { duration: m.duration.instant },
      },
    }),
  };
}

const CUT_VARIANTS: Variants = {
  enter: { width: "auto", scale: 1, opacity: 1, y: 0, filter: "none" },
  center: { width: "auto", scale: 1, opacity: 1, y: 0, filter: "none", transition: { duration: 0 } },
  exit: { width: 0, opacity: 0, transition: { duration: 0 } },
};

/** 单个滚轮字形：位置、透明度和运动模糊都直接由滚轮 MotionValue 推导。 */
function Glyph({ position, digit, blurMax }: { position: MotionValue<number>; digit: number; blurMax: number }) {
  const offset = (current: number) => ((((digit - current) % 10) + 15) % 10) - 5;
  const y = useTransform(position, (current) => `${offset(current) * 1.05}em`);
  const opacity = useTransform(position, (current) => Math.max(0, 1 - Math.abs(offset(current)) ** 1.5 * 1.1));
  const visibility = useTransform(position, (current) => (Math.abs(offset(current)) >= 1 ? "hidden" : "visible"));
  const filter = useTransform(position, (current) => {
    const distance = Math.abs(offset(current));
    const px = distance * blurMax * 0.75;
    return px < 0.05 || distance >= 1 ? "none" : `blur(${px.toFixed(2)}px)`;
  });
  return (
    <motion.span className="ui-number-field__glyph" style={{ y, opacity, filter, visibility }}>
      {digit}
    </motion.span>
  );
}

/** 单列数字滚轮：沿数值变化方向滚动，超过半圈时走近路，连按时可中途无顿挫改道。 */
function Wheel({ digit, direction, instant }: { digit: number; direction: number; instant: boolean }) {
  const m = useMotionTokens();
  const position = useMotionValue(digit);
  const wheel = useRef({ digit, target: digit });
  useLayoutEffect(() => {
    const state = wheel.current;
    if (state.digit === digit) return;
    let delta = direction > 0 ? (digit - state.digit + 10) % 10 : -((state.digit - digit + 10) % 10);
    if (Math.abs(delta) > 5) delta -= Math.sign(delta) * 10;
    state.target += delta;
    state.digit = digit;
    if (instant) {
      position.jump(state.target);
    } else {
      animate(position, state.target, m.spring);
    }
  }, [digit, direction, instant, position, m.spring]);
  return (
    <>
      <span className="ui-number-field__sizer">0</span>
      {DIGITS.map((item) => (
        <Glyph key={item} position={position} digit={item} blurMax={m.swapBlur} />
      ))}
    </>
  );
}

/** 完整数值的逐位滚轮展示。 */
export function NumberDigits({
  value,
  format,
  direction,
  instant,
}: {
  value: number;
  format: Intl.NumberFormat;
  direction: number;
  instant: boolean;
}) {
  const m = useMotionTokens();
  const slotVariants = useMemo(() => createSlotVariants(m), [m]);
  const variants = instant ? CUT_VARIANTS : slotVariants;
  const parts = useMemo(() => partsOf(value, format), [value, format]);
  return (
    <AnimatePresence initial={false} custom={direction}>
      {parts.map((part) => (
        <motion.span
          key={part.key}
          className={"digit" in part ? "ui-number-field__column" : "ui-number-field__symbol"}
          custom={direction}
          variants={variants}
          initial="enter"
          animate="center"
          exit="exit"
        >
          {"digit" in part ? <Wheel digit={part.digit} direction={direction} instant={instant} /> : part.text}
        </motion.span>
      ))}
    </AnimatePresence>
  );
}

/** 动态字符串前后缀：按位置建 key，例如 "seat" → "seats" 时只滑开新增的 "s"。 */
export function AnimatedAffixText({ text, direction }: { text: string; direction: number }) {
  const m = useMotionTokens();
  const slotVariants = useMemo(() => createSlotVariants(m), [m]);
  return (
    <AnimatePresence initial={false} custom={direction}>
      {[...text].map((char, index) => (
        <motion.span
          key={`${index}:${char}`}
          className="ui-number-field__affix-char"
          custom={direction}
          variants={slotVariants}
          initial="enter"
          animate="center"
          exit="exit"
        >
          {char === " " ? "\u00A0" : char}
        </motion.span>
      ))}
    </AnimatePresence>
  );
}
