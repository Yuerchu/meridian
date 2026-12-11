"use client";

import { AnimatePresence, animate, motion, useMotionValue, useTransform, type MotionValue } from "motion/react";
import type { KeyboardEvent, ReactNode, Ref } from "react";
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useFocusWithin, useHover, useMove, useNumberFormatter } from "react-aria";
import type { NumberFieldProps as AriaNumberFieldProps, ValidationResult } from "react-aria-components";
import { Button as AriaButton, Group as AriaGroup, NumberField as AriaNumberField, NumberFieldStateContext } from "react-aria-components";
import { announce } from "../../lib/announce";
import { withUiClass } from "../../lib/class-name";
import { useStrings } from "../../lib/i18n";
import { MinusIcon, PlusIcon } from "../../lib/icons";
import { currentMotionTokens, useMotionTokens } from "../../lib/motion";
import { Description, FieldError, Label } from "../field/field";
import { Input } from "../text-field/text-field";
import { numberFieldStrings } from "./number-field.strings";
import { AnimatedAffixText, NumberDigits, rubber } from "./number-odometer";
import "./number-field.css";

/**
 * 用于输入数量、金额、百分比等需要精确控制与步进微调的数值，支持左右步进按钮、滚轮数字动效、边界回弹反馈与本地化格式显示。
 *
 * @packageDocumentation
 * @category 表单
 * @status 实验中
 */

/** 输入框前后的补充文字；传入函数时可随当前数值变化（如按单复数切换单位）。 */
export type NumberFieldAffix = ReactNode | ((value: number) => ReactNode);

export interface NumberFieldProps extends Omit<AriaNumberFieldProps, "children"> {
  /** 可见标签。若不显示可见标签，需传入 `aria-label`。 */
  label?: ReactNode;
  /** 输入框下方的说明文字，如取值范围和单位说明。 */
  description?: ReactNode;
  /** 校验失败时显示的错误信息。 */
  errorMessage?: string | ((validation: ValidationResult) => string);
  /** 占位文字。 */
  placeholder?: string;
  /**
   * 控件尺寸。
   * @default "md"
   */
  size?: "sm" | "md" | "lg";
  /** 输入框左侧的固定或动态前缀（如“¥”），读屏会作为补充说明读出。货币和百分比优先使用 `formatOptions`。 */
  prefix?: NumberFieldAffix;
  /** 输入框右侧的固定或动态后缀（如“元/月”“台”“天”），读屏会作为补充说明读出。 */
  suffix?: NumberFieldAffix;
  /**
   * 是否开启按住标签左右拖动调值（每 4px 调整一个 `step`，按住 `Shift` 快十倍，按住 `Alt` 慢十倍），适用于属性面板等需要高频微调的场景，需配合可见 `label` 使用。
   */
  isScrubbable?: boolean;
  /**
   * 触及最小或最大边界时是否在标签右侧浮出简短范围提示（如“最大 99”）；传 `false` 关闭，传函数可自定义文案。
   * @default true
   */
  limitHint?: boolean | ((edge: "min" | "max", limit: number) => string);
  /** 指向底层 `input` 元素的引用。 */
  ref?: Ref<HTMLInputElement>;
}

/** 拖多少像素算一个 step */
const PX_PER_STEP = 4;
/** 长按步进按钮的首次重复延迟、最快重复间隔与边界持续施压间隔（毫秒） */
const HOLD_DELAY = 400;
const HOLD_FASTEST = 40;
const LIMIT_PUSH = 240;
/** 边界提示停留时间与输入低于最小值时的延迟提醒时间（毫秒） */
const LIMIT_HINT_MS = 1500;
const UNDER_WARN_MS = 700;
/** 连续顶撞边界的累计窗口、增幅和上限 */
const PUSH_WINDOW = 700;
const PUSH_GAIN = 0.22;
const PUSH_CAP = 4;
/** 顶撞边界时给数值的初速度（px/s） */
const BUMP_VELOCITY = 130;

type StrainSource = "button" | "key" | "scrub" | "type";

function resolveAffix(affix: NumberFieldAffix | undefined, value: number): ReactNode {
  if (typeof affix === "function") return affix(value);
  return affix ?? null;
}

/**
 * 数字输入框，基于 React Aria NumberField。左侧为 `−` 按钮、右侧为 `+` 按钮、居中展示带逐位滚轮动效的格式化数值；
 * 支持长按加速步进、边界弹簧顶撞与提示、方向键 / `PageUp` / `PageDown` / `Home` / `End` 调值以及可选的标签拖动微调。
 *
 * @promote value, defaultValue, onChange, minValue, maxValue, step, formatOptions, isRequired, isInvalid, isDisabled, isReadOnly, validate, name
 */
export function NumberField({
  label,
  description,
  errorMessage,
  placeholder,
  size = "md",
  prefix,
  suffix,
  isScrubbable = false,
  limitHint = true,
  ref,
  className,
  ...props
}: NumberFieldProps) {
  const uid = useId();
  const inputId = props.id ?? `${uid}-input`;
  const prefixId = prefix != null ? `${uid}-prefix` : undefined;
  const suffixId = suffix != null ? `${uid}-suffix` : undefined;
  const limitId = `${uid}-limit`;
  const describedBy = [prefixId, suffixId, props["aria-describedby"]].filter(Boolean).join(" ") || undefined;

  return (
    <AriaNumberField
      {...props}
      id={inputId}
      aria-describedby={describedBy}
      className={withUiClass("ui-text-field ui-number-field", className)}
      data-size={size}
    >
      <NumberFieldInner
        label={label}
        description={description}
        errorMessage={errorMessage}
        placeholder={placeholder}
        prefix={prefix}
        suffix={suffix}
        prefixId={prefixId}
        suffixId={suffixId}
        limitId={limitId}
        inputId={inputId}
        isScrubbable={isScrubbable}
        limitHint={limitHint}
        step={props.step ?? 1}
        minValue={props.minValue}
        maxValue={props.maxValue}
        formatOptions={props.formatOptions}
        isDisabled={Boolean(props.isDisabled)}
        isReadOnly={Boolean(props.isReadOnly)}
        isInvalid={Boolean(props.isInvalid)}
        inputRef={ref}
      />
    </AriaNumberField>
  );
}

interface NumberFieldInnerProps {
  label?: ReactNode;
  description?: ReactNode;
  errorMessage?: string | ((validation: ValidationResult) => string);
  placeholder?: string;
  prefix?: NumberFieldAffix;
  suffix?: NumberFieldAffix;
  prefixId?: string;
  suffixId?: string;
  limitId: string;
  inputId?: string;
  isScrubbable: boolean;
  limitHint: boolean | ((edge: "min" | "max", limit: number) => string);
  step: number;
  minValue?: number;
  maxValue?: number;
  formatOptions?: Intl.NumberFormatOptions;
  isDisabled: boolean;
  isReadOnly: boolean;
  isInvalid: boolean;
  inputRef?: Ref<HTMLInputElement>;
}

function NumberFieldInner({
  label,
  description,
  errorMessage,
  placeholder,
  prefix,
  suffix,
  prefixId,
  suffixId,
  limitId,
  inputId,
  isScrubbable,
  limitHint,
  step,
  minValue,
  maxValue,
  formatOptions,
  isDisabled,
  isReadOnly,
  isInvalid,
  inputRef,
}: NumberFieldInnerProps) {
  const state = useContext(NumberFieldStateContext);
  const t = useStrings(numberFieldStrings);
  const formatter = useNumberFormatter(formatOptions);

  const [editing, setEditing] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const [pushed, setPushed] = useState<1 | -1 | 0>(0);
  const [underWarn, setUnderWarn] = useState(false);
  const [focused, setFocused] = useState(false);

  const controlRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLSpanElement>(null);
  const localInputRef = useRef<HTMLInputElement>(null);
  const minusIconRef = useRef<HTMLSpanElement>(null);
  const plusIconRef = useRef<HTMLSpanElement>(null);

  const holdTimer = useRef<number | undefined>(undefined);
  const pushedTimer = useRef<number | undefined>(undefined);
  const underTimer = useRef<number | undefined>(undefined);
  const strainTimer = useRef<number | undefined>(undefined);
  const effort = useRef({ edge: 0, count: 0, at: 0 });
  const editStart = useRef(state?.numberValue ?? Number.NaN);
  const shiftFrom = useRef<number | null>(null);
  const pointerStepped = useRef(false);
  const stateRef = useRef(state);
  const strainRef = useRef<(edge: 1 | -1, source: StrainSource) => void>(() => {});

  const bumpY = useMotionValue(0);
  const scrubX = useMotionValue(0);
  const shiftX = useMotionValue(0);
  const x = useTransform(() => scrubX.get() + shiftX.get());

  const { hoverProps, isHovered } = useHover({ isDisabled });
  const { focusWithinProps } = useFocusWithin({
    isDisabled,
    onFocusWithinChange: setFocused,
  });

  const numberValue = state?.numberValue ?? Number.NaN;
  const hasValue = Number.isFinite(numberValue);
  const safeValue = hasValue ? numberValue : 0;
  const inputValue = state?.inputValue ?? "";
  const formattedText = hasValue ? formatter.format(safeValue) : "";
  const effectiveMin = state?.minValue ?? minValue;
  const effectiveMax = state?.maxValue ?? maxValue;

  const [trail, setTrail] = useState<{ value: number; direction: 1 | -1 }>({ value: safeValue, direction: 1 });
  if (hasValue && trail.value !== numberValue) {
    setTrail({ value: numberValue, direction: numberValue > trail.value ? 1 : -1 });
  }
  const direction: 1 | -1 = hasValue && trail.value !== numberValue ? (numberValue > trail.value ? 1 : -1) : trail.direction;

  const formatBound = (limit: number) => {
    const p = resolveAffix(prefix, limit);
    const s = resolveAffix(suffix, limit);
    const pText = typeof p === "string" ? p : "";
    const sText = typeof s === "string" ? s : "";
    return `${pText}${formatter.format(limit)}${sText}`.trim();
  };

  const clearUnder = () => {
    window.clearTimeout(underTimer.current);
    setUnderWarn(false);
  };

  const stopHold = () => {
    window.clearTimeout(holdTimer.current);
    holdTimer.current = undefined;
  };

  const captureShift = () => {
    const group = groupRef.current;
    if (group && shiftFrom.current === null) {
      shiftFrom.current = group.getBoundingClientRect().left - scrubX.get() - shiftX.get();
    }
  };

  const strain = (edge: 1 | -1, source: StrainSource) => {
    const now = performance.now();
    const push = effort.current;
    push.count = push.edge === edge && now - push.at < PUSH_WINDOW ? push.count + 1 : 1;
    push.edge = edge;
    push.at = now;

    const control = controlRef.current;
    if (control) {
      control.dataset.strain = edge > 0 ? "max" : "min";
      window.clearTimeout(strainTimer.current);
      strainTimer.current = window.setTimeout(() => {
        delete control.dataset.strain;
      }, 420);
    }

    const tokens = currentMotionTokens();
    const amp = tokens.enterDistance / 4;
    if (amp > 0) {
      animate(bumpY, 0, {
        ...tokens.springGesture,
        velocity: -edge * BUMP_VELOCITY * amp * (1 + Math.min(push.count - 1, PUSH_CAP) * PUSH_GAIN),
      });
      const icon = (edge > 0 ? plusIconRef : minusIconRef).current;
      if (icon && (source === "button" || source === "key")) {
        animate(icon, { x: [0, -2.5 * amp, 2.5 * amp, -1.5 * amp, 1 * amp, 0] }, { duration: tokens.duration.standard * 1.3, ease: tokens.ease.standard });
      }
    }

    const limit = edge > 0 ? effectiveMax : effectiveMin;
    if (limit !== undefined && Number.isFinite(limit)) {
      if (limitHint) {
        setPushed(edge);
        window.clearTimeout(pushedTimer.current);
        pushedTimer.current = window.setTimeout(() => setPushed(0), LIMIT_HINT_MS);
      }
      if (source !== "scrub") {
        const text = formatBound(limit);
        announce(edge > 0 ? t.atMax({ value: text }) : t.atMin({ value: text }), "polite");
      }
    }
  };

  useLayoutEffect(() => {
    stateRef.current = state;
    strainRef.current = strain;
  });

  useLayoutEffect(() => {
    const from = shiftFrom.current;
    const group = groupRef.current;
    shiftFrom.current = null;
    if (from === null || !group) return;
    const delta = from - (group.getBoundingClientRect().left - scrubX.get() - shiftX.get());
    if (Math.abs(delta) < 0.5) return;
    shiftX.set(shiftX.get() + delta);
    animate(shiftX, 0, currentMotionTokens().spring);
  });

  useEffect(
    () => () => {
      window.clearTimeout(holdTimer.current);
      window.clearTimeout(pushedTimer.current);
      window.clearTimeout(underTimer.current);
      window.clearTimeout(strainTimer.current);
    },
    [],
  );

  const stepOnce = (toward: 1 | -1, source: StrainSource): boolean => {
    const current = stateRef.current;
    if (!current || isDisabled || isReadOnly) return false;
    captureShift();
    if (editing) {
      setEditing(false);
      clearUnder();
      current.commit();
    }
    const canMove = toward > 0 ? current.canIncrement : current.canDecrement;
    if (!canMove) {
      strainRef.current(toward, source);
      return false;
    }
    if (toward > 0) current.increment();
    else current.decrement();
    return true;
  };

  const startHold = (toward: 1 | -1) => {
    stopHold();
    const movedFirst = stepOnce(toward, "button");
    let count = 0;
    const tick = () => {
      const moved = stepOnce(toward, "button");
      holdTimer.current = window.setTimeout(tick, moved ? Math.max(HOLD_FASTEST, 150 * 0.86 ** ++count) : LIMIT_PUSH);
    };
    holdTimer.current = window.setTimeout(tick, movedFirst ? HOLD_DELAY : LIMIT_PUSH + 120);
  };

  const checkTypedRange = (next: number) => {
    clearUnder();
    if (!Number.isFinite(next)) return;
    if (effectiveMin !== undefined && next < effectiveMin) {
      underTimer.current = window.setTimeout(() => setUnderWarn(true), UNDER_WARN_MS);
    }
  };

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowUp" || event.key === "PageUp") {
      if (editing) {
        captureShift();
        setEditing(false);
        clearUnder();
      }
      if (state && !state.canIncrement && effectiveMax !== undefined) {
        strain(1, "key");
      }
      return;
    }
    if (event.key === "ArrowDown" || event.key === "PageDown") {
      if (editing) {
        captureShift();
        setEditing(false);
        clearUnder();
      }
      if (state && !state.canDecrement && effectiveMin !== undefined) {
        strain(-1, "key");
      }
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      if (!editing) captureShift();
      return;
    }
    if (event.key === "Enter" && editing) {
      captureShift();
      const clampedEdge =
        hasValue && effectiveMax !== undefined && numberValue > effectiveMax
          ? 1
          : hasValue && effectiveMin !== undefined && numberValue < effectiveMin
            ? -1
            : 0;
      setEditing(false);
      clearUnder();
      if (clampedEdge !== 0) strain(clampedEdge, "type");
      return;
    }
    if (event.key === "Escape" && editing) {
      captureShift();
      setEditing(false);
      clearUnder();
      if (state && Number.isFinite(editStart.current)) {
        state.setNumberValue(editStart.current);
      }
    }
  };

  const setMergedInputRef = (node: HTMLInputElement | null) => {
    localInputRef.current = node;
    if (typeof inputRef === "function") inputRef(node);
    else if (inputRef) inputRef.current = node;
  };

  const resolvedPrefix = resolveAffix(prefix, safeValue);
  const resolvedSuffix = resolveAffix(suffix, safeValue);
  const stepDisabled = isDisabled || isReadOnly;
  const atMin = !stepDisabled && state != null && !state.canDecrement;
  const atMax = !stepDisabled && state != null && !state.canIncrement;

  const outside: 1 | -1 | 0 =
    !editing || !hasValue
      ? 0
      : effectiveMax !== undefined && numberValue > effectiveMax
        ? 1
        : effectiveMin !== undefined && numberValue < effectiveMin && underWarn
          ? -1
          : 0;

  const noteEdge: 1 | -1 | 0 = limitHint ? outside || pushed : 0;
  const noteLimit = noteEdge > 0 ? effectiveMax : noteEdge < 0 ? effectiveMin : undefined;
  const noteText =
    !noteEdge || noteLimit === undefined || !Number.isFinite(noteLimit)
      ? ""
      : typeof limitHint === "function"
        ? limitHint(noteEdge > 0 ? "max" : "min", noteLimit)
        : noteEdge > 0
          ? t.maxHint({ value: formatBound(noteLimit) })
          : t.minHint({ value: formatBound(noteLimit) });

  const showOdometer = hasValue && !editing;
  const mirrorText = editing ? inputValue || placeholder || "0" : formattedText || placeholder || "0";

  return (
    <>
      {label ? (
        <div className="ui-number-field__head">
          <Label>
            {isScrubbable && !isDisabled && !isReadOnly ? (
              <ScrubHandle
                step={step}
                min={effectiveMin}
                max={effectiveMax}
                scrubX={scrubX}
                onScrubbingChange={setScrubbing}
                onBoundary={(edge) => strain(edge, "scrub")}
              >
                {label}
              </ScrubHandle>
            ) : (
              label
            )}
          </Label>
          <LimitNote id={limitId} edge={noteEdge} text={noteText} />
        </div>
      ) : null}

      <div
        ref={controlRef}
        {...hoverProps}
        {...focusWithinProps}
        className="ui-text-field__control ui-number-field__control"
        data-hovered={isHovered || undefined}
        data-focus-within={focused || undefined}
        data-disabled={isDisabled || undefined}
        data-readonly={isReadOnly || undefined}
        data-invalid={isInvalid || undefined}
        data-scrubbing={scrubbing || undefined}
        data-warn={outside ? (outside > 0 ? "max" : "min") : undefined}
      >
        <AriaButton
          slot={null}
          excludeFromTabOrder
          className="ui-number-field__step"
          data-side="start"
          aria-label={t.decrement}
          isDisabled={stepDisabled}
          aria-disabled={atMin || undefined}
          data-limit={atMin || undefined}
          onMouseDown={(event) => event.preventDefault()}
          onContextMenu={(event) => event.preventDefault()}
          onPressStart={(event) => {
            if (event.pointerType !== "keyboard" && event.pointerType !== "virtual") {
              pointerStepped.current = true;
              startHold(-1);
            }
          }}
          onPressEnd={stopHold}
          onPress={() => {
            if (pointerStepped.current) {
              pointerStepped.current = false;
              return;
            }
            stepOnce(-1, "button");
          }}
        >
          <span ref={minusIconRef} className="ui-number-field__step-icon" aria-hidden="true">
            <MinusIcon />
          </span>
        </AriaButton>

        <AriaGroup
          className="ui-number-field__value-wrap"
          onMouseDown={(event) => {
            if (event.target !== localInputRef.current) event.preventDefault();
          }}
          onClick={(event) => {
            if (!isDisabled && event.target !== localInputRef.current) {
              localInputRef.current?.focus();
              localInputRef.current?.select();
            }
          }}
        >
          <motion.span ref={groupRef} className="ui-number-field__value" style={{ x, y: bumpY }}>
            {prefixId && resolvedPrefix != null ? (
              <label id={prefixId} htmlFor={inputId} className="ui-text-field__affix ui-number-field__affix" data-side="start">
                {typeof resolvedPrefix === "string" ? <AnimatedAffixText text={resolvedPrefix} direction={direction} /> : resolvedPrefix}
              </label>
            ) : null}

            <span className="ui-number-field__number" data-editing={editing || undefined} data-empty={!hasValue || undefined}>
              <span className="ui-number-field__mirror" aria-hidden="true">
                {mirrorText}
              </span>
              {hasValue ? (
                <span className="ui-number-field__display" data-hidden={!showOdometer || undefined} aria-hidden="true">
                  <NumberDigits value={safeValue} format={formatter} direction={direction} instant={editing} />
                </span>
              ) : null}
              <Input
                ref={setMergedInputRef}
                placeholder={placeholder}
                className="ui-number-field__input"
                onInput={() => {
                  if (!editing) {
                    editStart.current = numberValue;
                    setEditing(true);
                  }
                  captureShift();
                  // stateRef 在下一次渲染前仍是旧值；用微任务等 React Aria 更新 state.numberValue 后检查下界延迟提示
                  queueMicrotask(() => {
                    const next = stateRef.current?.numberValue;
                    if (next !== undefined) checkTypedRange(next);
                  });
                }}
                onKeyDown={onInputKeyDown}
                onBlur={() => {
                  stopHold();
                  if (!editing) return;
                  captureShift();
                  const clampedEdge =
                    hasValue && effectiveMax !== undefined && numberValue > effectiveMax
                      ? 1
                      : hasValue && effectiveMin !== undefined && numberValue < effectiveMin
                        ? -1
                        : 0;
                  setEditing(false);
                  clearUnder();
                  if (clampedEdge !== 0) strain(clampedEdge, "type");
                }}
              />
            </span>

            {suffixId && resolvedSuffix != null ? (
              <label id={suffixId} htmlFor={inputId} className="ui-text-field__affix ui-number-field__affix" data-side="end">
                {typeof resolvedSuffix === "string" ? <AnimatedAffixText text={resolvedSuffix} direction={direction} /> : resolvedSuffix}
              </label>
            ) : null}
          </motion.span>
        </AriaGroup>

        <AriaButton
          slot={null}
          excludeFromTabOrder
          className="ui-number-field__step"
          data-side="end"
          aria-label={t.increment}
          isDisabled={stepDisabled}
          aria-disabled={atMax || undefined}
          data-limit={atMax || undefined}
          onMouseDown={(event) => event.preventDefault()}
          onContextMenu={(event) => event.preventDefault()}
          onPressStart={(event) => {
            if (event.pointerType !== "keyboard" && event.pointerType !== "virtual") {
              pointerStepped.current = true;
              startHold(1);
            }
          }}
          onPressEnd={stopHold}
          onPress={() => {
            if (pointerStepped.current) {
              pointerStepped.current = false;
              return;
            }
            stepOnce(1, "button");
          }}
        >
          <span ref={plusIconRef} className="ui-number-field__step-icon" aria-hidden="true">
            <PlusIcon />
          </span>
        </AriaButton>
      </div>

      {description ? <Description>{description}</Description> : null}
      <FieldError>{errorMessage}</FieldError>
    </>
  );
}

/** 边界提示：从所守边界方向轻微浮入（上限从下往上，下限从上往下），停留后原位淡出。 */
function LimitNote({ id, edge, text }: { id: string; edge: 1 | -1 | 0; text: string }) {
  const m = useMotionTokens();
  return (
    <AnimatePresence initial={false}>
      {edge !== 0 && text ? (
        <motion.span
          key="limit"
          id={id}
          className="ui-number-field__limit"
          initial={{ opacity: 0, y: edge * m.swapDistance, filter: `blur(${m.swapBlur}px)` }}
          animate={{ opacity: 1, y: 0, filter: "blur(0px)", transitionEnd: { filter: "none" } }}
          exit={{ opacity: 0, transition: { duration: m.duration.standard, ease: m.ease.standard } }}
          transition={{ y: m.spring, opacity: { duration: m.duration.fast }, filter: { duration: m.duration.fast } }}
        >
          {text}
        </motion.span>
      ) : null}
    </AnimatePresence>
  );
}

/**
 * 标签里可以左右拖的那段文字。按下时记下当前值，按累计水平位移换算成新值（每 4px 一个 step，Shift 快十倍、Alt 慢十倍）；
 * 拖过最小/最大边界时带动数值呈现橡皮筋阻尼位移，松手弹簧回位。
 */
function ScrubHandle({
  step,
  min,
  max,
  scrubX,
  onScrubbingChange,
  onBoundary,
  children,
}: {
  step: number;
  min?: number;
  max?: number;
  scrubX: MotionValue<number>;
  onScrubbingChange: (active: boolean) => void;
  onBoundary: (edge: 1 | -1) => void;
  children: ReactNode;
}) {
  const state = useContext(NumberFieldStateContext);
  const [scrubbing, setScrubbing] = useState(false);
  const start = useRef(0);
  const moved = useRef(0);
  const lastEdge = useRef<1 | -1 | 0>(0);
  const decimals = (String(step).split(".")[1] ?? "").length;
  const { moveProps } = useMove({
    onMoveStart(e) {
      if (e.pointerType === "keyboard" || !state) return;
      start.current = Number.isNaN(state.numberValue) ? (min ?? 0) : state.numberValue;
      moved.current = 0;
      lastEdge.current = 0;
      setScrubbing(true);
      onScrubbingChange(true);
    },
    onMove(e) {
      if (e.pointerType === "keyboard" || !state) return;
      const rate = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
      moved.current += e.deltaX * rate;
      const raw = start.current + (moved.current / PX_PER_STEP) * step;
      let next = start.current + Math.round(moved.current / PX_PER_STEP) * step;
      let overPx = 0;
      let edge: 1 | -1 | 0 = 0;
      if (min !== undefined && raw < min) {
        next = min;
        overPx = ((raw - min) / step) * PX_PER_STEP;
        edge = -1;
      } else if (max !== undefined && raw > max) {
        next = max;
        overPx = ((raw - max) / step) * PX_PER_STEP;
        edge = 1;
      } else {
        if (min !== undefined) next = Math.max(min, next);
        if (max !== undefined) next = Math.min(max, next);
      }
      next = Number(next.toFixed(decimals));
      if (next !== state.numberValue) state.setNumberValue(next);
      const amp = currentMotionTokens().enterDistance / 4;
      scrubX.set(rubber(overPx) * amp);
      if (edge !== 0 && edge !== lastEdge.current) {
        onBoundary(edge);
      }
      lastEdge.current = edge;
    },
    onMoveEnd() {
      setScrubbing(false);
      onScrubbingChange(false);
      lastEdge.current = 0;
      animate(scrubX, 0, currentMotionTokens().spring);
    },
  });
  return (
    <span {...moveProps} className="ui-number-field__scrub" data-scrubbing={scrubbing || undefined}>
      {children}
    </span>
  );
}
