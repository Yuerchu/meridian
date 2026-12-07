"use client";

import type { CSSProperties, ReactNode, Ref } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { mergeProps, mergeRefs, useFocusRing, useTooltipTrigger } from "react-aria";
import type { TooltipProps as AriaTooltipProps, TooltipTriggerComponentProps } from "react-aria-components";
import { Tooltip as AriaTooltip, TooltipTrigger as AriaTooltipTrigger, TooltipTriggerStateContext } from "react-aria-components";
import { useTooltipTriggerState } from "react-stately";
import { withUiClass } from "../../lib/class-name";
import "./tooltip.css";

/**
 * 指针悬停或键盘聚焦时在触发元素旁展示的简短文字提示，用于补充图标按钮名称或快捷键说明。
 *
 * @packageDocumentation
 * @category 弹层
 * @status 实验中
 */

export interface TooltipTriggerProps extends TooltipTriggerComponentProps {
  /**
   * 指针悬停后延迟显示提示的时间（毫秒）；刚显示过一次后短时间内移至其他触发器会立即显示。
   * @default 600
   */
  delay?: number;
  /**
   * 指针离开触发元素后保持打开的缓冲时间（毫秒），便于指针移入提示框（满足 WCAG 1.4.13）。
   * @default 300
   */
  closeDelay?: number;
}

/**
 * 包裹触发元素与 Tooltip，要求触发元素本身可聚焦。
 *
 * @promote isOpen, defaultOpen, onOpenChange, isDisabled, trigger
 */
export function TooltipTrigger({ delay = 600, closeDelay = 300, ...props }: TooltipTriggerProps) {
  return <AriaTooltipTrigger {...props} delay={delay} closeDelay={closeDelay} />;
}

export interface TooltipProps extends Omit<AriaTooltipProps, "children"> {
  /** 简短的纯文本提示内容，不要在其中放置链接或按钮等可交互元素。 */
  children?: ReactNode;
  /** 指向提示框根元素的引用。 */
  ref?: Ref<HTMLDivElement>;
}

/**
 * 基于 React Aria Tooltip 封装，显示时通过 aria-describedby 关联触发元素，支持 Esc 关闭与指针移入保持，触屏设备不显示。
 *
 * @promote placement, offset
 */
export function Tooltip({ className, offset = 6, ...props }: TooltipProps) {
  return <AriaTooltip {...props} offset={offset} className={withUiClass("ui-tooltip", className)} />;
}

export interface TruncatedTextProps {
  /** 需要截断展示的文本内容；发生溢出时默认直接作为 Tooltip 内容显示全文。 */
  children: ReactNode;
  /**
   * 最多显示的行数。`1` 为单行省略号截断，大于 `1` 时采用多行截断（`-webkit-line-clamp`）。
   * @default 1
   */
  lines?: number;
  /** 提示框中展示的完整文本；未传入时直接使用 `children`。 */
  tooltip?: ReactNode;
  /**
   * 提示框相对于截断文本的弹出位置，空间不足时自动翻转。
   * @default "top"
   */
  placement?: TooltipProps["placement"];
  /**
   * 指针悬停后延迟显示提示的时间（毫秒）。
   * @default 600
   */
  delay?: number;
  /**
   * 指针离开后保持打开的缓冲时间（毫秒）。
   * @default 300
   */
  closeDelay?: number;
  /** 根元素上的自定义类名。 */
  className?: string;
  /** 附加到文本元素上的行内样式。 */
  style?: CSSProperties;
  /** 指向文本根元素的引用。 */
  ref?: Ref<HTMLSpanElement>;
}

/** 判断文本元素是否真正溢出（留 1px 余量，避免小数缩放误判）。 */
function isElementTruncated(el: HTMLElement, lines: number): boolean {
  if (lines > 1) return el.scrollHeight > el.clientHeight + 1;
  return el.scrollWidth > el.clientWidth + 1;
}

/**
 * 截断文本组件：仅在文本确实发生单行或多行溢出时才启用 Tooltip 与键盘聚焦；未截断时保持普通静态文本，不渲染 Tooltip 也不写入 `aria-describedby`。
 */
export function TruncatedText({
  children,
  lines = 1,
  tooltip,
  placement = "top",
  delay = 600,
  closeDelay = 300,
  className,
  style,
  ref,
}: TruncatedTextProps) {
  const textRef = useRef<HTMLSpanElement>(null);
  const [isTruncated, setTruncated] = useState(false);
  const { focusProps, isFocusVisible } = useFocusRing();
  const state = useTooltipTriggerState({ delay, closeDelay, isDisabled: !isTruncated });
  const { triggerProps, tooltipProps } = useTooltipTrigger({ delay, closeDelay, isDisabled: !isTruncated }, state, textRef);
  const isMulti = lines > 1;

  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) return;
    const measure = () => {
      const next = isElementTruncated(el, lines);
      setTruncated((prev) => (prev === next ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [children, lines, className, style]);

  useEffect(() => {
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    if (!fonts?.ready) return;
    let active = true;
    void fonts.ready.then(() => {
      const el = textRef.current;
      if (!active || !el) return;
      const next = isElementTruncated(el, lines);
      setTruncated((prev) => (prev === next ? prev : next));
    });
    return () => {
      active = false;
    };
  }, [children, lines]);

  const cls = className ? `ui-truncated-text ${className}` : "ui-truncated-text";
  const mergedStyle: CSSProperties | undefined = isMulti
    ? ({ ...style, "--ui-truncated-lines": lines } as CSSProperties)
    : style;
  const mergedRef = mergeRefs(textRef, ref ?? null);
  const interactiveProps = isTruncated ? mergeProps(focusProps, triggerProps) : undefined;

  return (
    <>
      <span
        {...interactiveProps}
        ref={mergedRef}
        className={cls}
        data-lines={isMulti ? "multi" : "single"}
        data-truncated={isTruncated || undefined}
        data-focus-visible={isTruncated && isFocusVisible ? true : undefined}
        style={mergedStyle}
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- 截断文本仅在溢出时允许键盘聚焦以触发 Tooltip 展示全文
        tabIndex={isTruncated ? 0 : undefined}
      >
        {children}
      </span>
      {isTruncated ? (
        <TooltipTriggerStateContext.Provider value={state}>
          <AriaTooltip
            {...tooltipProps}
            triggerRef={textRef}
            placement={placement}
            offset={6}
            className="ui-tooltip"
          >
            {tooltip ?? children}
          </AriaTooltip>
        </TooltipTriggerStateContext.Provider>
      ) : null}
    </>
  );
}
