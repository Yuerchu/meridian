"use client";

import type { HTMLAttributes, ReactNode, Ref } from "react";
import "./text.css";

/**
 * 渲染正文、次要说明与注释等文本内容，统一绑定字体字号与颜色语义 token。
 * 适用于 block、模板及应用界面中的段落说明、空态文案、状态提示与辅助文字，避免手写裸 `<p>` 丢失排版层级。
 *
 * @packageDocumentation
 * @category 展示
 * @status 实验中
 */

export type TextSize = "body" | "small" | "caption";

export type TextTone = "default" | "secondary" | "danger";

export type TextWeight = "regular" | "medium";

export interface TextProps extends Omit<HTMLAttributes<HTMLElement>, "title" | "color"> {
  /** 文本内容。 */
  children?: ReactNode;
  /**
   * 渲染的 HTML 元素标签；段落默认使用 `p`，行内文本可使用 `span`，需要承载块级结构时使用 `div`。
   * @default "p"
   */
  as?: "p" | "span" | "div";
  /**
   * 视觉字号规格，对应 `--text-body`、`--text-small` 与 `--text-caption`。
   * @default "body"
   */
  size?: TextSize;
  /**
   * 字重规格：`body` 与 `small` 在 `medium` 下切换到 `--text-body-medium` 与 `--text-small-medium`。
   * @default "regular"
   */
  weight?: TextWeight;
  /**
   * 文字颜色语义：正文主色、次要说明色或危险提示色。
   * @default "default"
   */
  tone?: TextTone;
  /** 水平对齐方式。 */
  align?: "start" | "center" | "end";
  /** 单行超出时截断并显示省略号。 */
  truncate?: boolean;
  /** 附加到根元素的类名。 */
  className?: string;
  /** 指向底层元素。 */
  ref?: Ref<HTMLElement>;
}

/**
 * 通用文本组件，用 `size`、`weight`、`tone` 与 `as` 控制排版层级与语义元素。
 *
 * @promote size, tone, weight, as
 */
export function Text({
  children,
  as: Tag = "p",
  size = "body",
  weight = "regular",
  tone = "default",
  align,
  truncate,
  className,
  ref,
  ...props
}: TextProps) {
  return (
    <Tag
      {...props}
      ref={ref as Ref<HTMLParagraphElement & HTMLSpanElement & HTMLDivElement>}
      className={className ? `ui-text ${className}` : "ui-text"}
      data-size={size}
      data-weight={weight}
      data-tone={tone}
      data-align={align}
      data-truncate={truncate || undefined}
    >
      {children}
    </Tag>
  );
}
