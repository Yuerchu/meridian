"use client";

import type { HTMLAttributes, ReactNode, Ref } from "react";
import "./heading.css";

/**
 * 渲染应用内页面、区块与卡片标题，将语义层级（`h1`–`h6`）与视觉字号（`--text-title-1/2/3`、`--text-headline`）解耦。
 * 适用于管理后台、表单分节、侧栏抽屉以及 block 与模板中的各级标题；官网随视口缩放的展示大标题请使用 `SectionHeading`。
 *
 * @packageDocumentation
 * @category 展示
 * @status 实验中
 */

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

export type HeadingSize = "title-1" | "title-2" | "title-3" | "headline";

export type HeadingTone = "default" | "secondary";

const DEFAULT_SIZE: Record<HeadingLevel, HeadingSize> = {
  1: "title-1",
  2: "title-2",
  3: "title-3",
  4: "headline",
  5: "headline",
  6: "headline",
};

export interface HeadingProps extends Omit<HTMLAttributes<HTMLHeadingElement>, "title" | "color"> {
  /** 标题文字内容。 */
  children?: ReactNode;
  /**
   * 语义标题层级，决定输出的 HTML 标签（`h1`–`h6`），应按页面大纲顺序设置。
   * @default 2
   */
  level?: HeadingLevel;
  /**
   * 视觉字号规格，对应 `--text-title-1`、`--text-title-2`、`--text-title-3` 与 `--text-headline`；未传时按 `level` 自动推导（1→`title-1`、2→`title-2`、3→`title-3`、4–6→`headline`）。
   */
  size?: HeadingSize;
  /**
   * 文字颜色语义：默认主色，或用于辅助分节的次要色。
   * @default "default"
   */
  tone?: HeadingTone;
  /** 水平对齐方式。 */
  align?: "start" | "center" | "end";
  /** 单行超出时截断并显示省略号。 */
  truncate?: boolean;
  /** 附加到标题元素上的类名。 */
  className?: string;
  /** 指向底层标题元素。 */
  ref?: Ref<HTMLHeadingElement>;
}

/**
 * 通用标题组件，按 `level` 输出对应的语义标题标签，并按 `size` 映射到排版字号 token。
 *
 * @promote level, size, tone
 */
export function Heading({
  children,
  level = 2,
  size,
  tone = "default",
  align,
  truncate,
  className,
  ref,
  ...props
}: HeadingProps) {
  const Tag = `h${level}` as const;
  const resolvedSize = size ?? DEFAULT_SIZE[level];
  return (
    <Tag
      {...props}
      ref={ref}
      className={className ? `ui-heading ${className}` : "ui-heading"}
      data-size={resolvedSize}
      data-tone={tone}
      data-align={align}
      data-truncate={truncate || undefined}
    >
      {children}
    </Tag>
  );
}
