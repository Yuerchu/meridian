"use client";

import type { Ref } from "react";
import { useEffect, useRef, useState } from "react";
import { mergeProps, useFocusWithin, useHover } from "react-aria";
import { Link as AriaLink } from "react-aria-components";
import { useStrings } from "../../lib/i18n";
import { tableOfContentsStrings } from "./table-of-contents.strings";
import "./table-of-contents.css";

/**
 * 列出当前页面的各级标题，点击可跳转至对应章节，并在页面滚动时自动高亮当前所在位置；支持常规侧栏与页边浮动细条两种形态。
 *
 * @packageDocumentation
 * @category 导航
 * @status 实验中
 */

export interface TocItem {
  /** 标题元素的 `id`。 */
  id: string;
  /** 目录中展示的标题文字。 */
  label: string;
  /** 标题层级（2 或 3），3 级标题会额外缩进。 */
  level: 2 | 3;
}

export interface TableOfContentsProps {
  /** 按页面阅读顺序排列的目录项列表。 */
  items: TocItem[];
  /**
   * 展示形态：`default` 为常驻侧栏目录；`rail` 为页边浮动短横条，悬停或键盘聚焦时展开成完整目录。
   * @default "default"
   */
  variant?: "default" | "rail";
  /**
   * `variant="rail"` 时短横条贴靠的逻辑侧与浮层展开方向；`end` 靠右贴边并向左展开，`start` 靠左贴边并向右展开。
   * @default "end"
   */
  side?: "end" | "start";
  /** 受控的当前高亮章节 `id`；不传时随页面滚动自动更新。 */
  activeId?: string;
  /** 当前高亮章节变化时的回调。 */
  onActiveChange?: (id: string) => void;
  /**
   * 导航地标的无障碍名称。
   * @default "本页目录"（英文界面 "On this page"）
   */
  "aria-label"?: string;
  /**
   * 标题滚动至距离视口顶部多少像素以内时判定为“当前所在章节”；页面有固定顶栏时可叠加顶栏高度。
   * @default 96
   */
  offset?: number;
  /** 根元素上的类名。 */
  className?: string;
  /** 指向 `<nav>` 元素的引用。 */
  ref?: Ref<HTMLElement>;
}

const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Space", " ", "Home", "End"]);

/**
 * 页面内锚点目录。组件渲染为带名称的 `nav` 地标区域，当前所在章节的链接带有 `aria-current="location"`。
 */
export function TableOfContents({
  items,
  variant = "default",
  side = "end",
  activeId: activeIdProp,
  onActiveChange,
  "aria-label": ariaLabelProp,
  offset = 96,
  className,
  ref,
}: TableOfContentsProps) {
  const t = useStrings(tableOfContentsStrings);
  const ariaLabel = ariaLabelProp === undefined ? t.label : ariaLabelProp;
  const [ownActiveId, setOwnActiveId] = useState<string | undefined>(items[0]?.id);
  const activeId = activeIdProp ?? ownActiveId;
  const isControlled = activeIdProp !== undefined;

  // 点击目录跳转后暂时锁定 scroll-spy，防止平滑滚动路过中间章节时高亮乱跳
  const lockedRef = useRef(false);
  const lockTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unlock = () => {
    lockedRef.current = false;
    if (lockTimerRef.current !== null) {
      clearTimeout(lockTimerRef.current);
      lockTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (isControlled) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      if (lockedRef.current) return;
      let current: string | undefined = items[0]?.id;
      for (const item of items) {
        const el = document.getElementById(item.id);
        if (el && el.getBoundingClientRect().top <= offset) current = item.id;
      }
      // 滚到页面底部时，最后几节可能永远到不了顶部：直接算最后一节
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) current = items.at(-1)?.id;
      setOwnActiveId((prev) => {
        if (prev !== current && current !== undefined) onActiveChange?.(current);
        return current;
      });
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const onScrollEnd = () => {
      if (!lockedRef.current) return;
      unlock();
      update();
    };
    const onUserScroll = () => {
      if (lockedRef.current) unlock();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (lockedRef.current && SCROLL_KEYS.has(e.key)) unlock();
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("scrollend", onScrollEnd, { passive: true });
    window.addEventListener("wheel", onUserScroll, { passive: true });
    window.addEventListener("touchstart", onUserScroll, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(frame);
      unlock();
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("scrollend", onScrollEnd);
      window.removeEventListener("wheel", onUserScroll);
      window.removeEventListener("touchstart", onUserScroll);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onScroll);
    };
  }, [items, offset, isControlled, onActiveChange]);

  const { hoverProps, isHovered } = useHover({});
  const [isFocusWithin, setFocusWithin] = useState(false);
  const { focusWithinProps } = useFocusWithin({ onFocusWithinChange: setFocusWithin });
  const isRail = variant === "rail";
  const isExpanded = isRail && (isHovered || isFocusWithin);
  const activeIndex = items.findIndex((item) => item.id === activeId);

  const selectItem = (id: string) => {
    if (!isControlled) setOwnActiveId(id);
    onActiveChange?.(id);
    lockedRef.current = true;
    if (lockTimerRef.current !== null) clearTimeout(lockTimerRef.current);
    lockTimerRef.current = setTimeout(unlock, 1000);
  };

  if (items.length === 0) return null;

  const list = (
    <ol className="ui-toc__list">
      {items.map((item) => (
        <li key={item.id} className="ui-toc__item" data-level={item.level}>
          <AriaLink
            href={`#${item.id}`}
            className="ui-toc__link"
            aria-current={activeId === item.id ? "location" : undefined}
            onPress={() => selectItem(item.id)}
          >
            {item.label}
          </AriaLink>
        </li>
      ))}
    </ol>
  );

  return (
    <nav
      ref={ref}
      aria-label={ariaLabel}
      className={className ? `ui-toc ${className}` : "ui-toc"}
      data-variant={variant}
      data-side={isRail ? side : undefined}
      data-expanded={isExpanded || undefined}
      {...(isRail ? mergeProps(hoverProps, focusWithinProps) : {})}
    >
      {isRail ? (
        <>
          <span className="ui-toc__bars" aria-hidden="true">
            {items.map((item, i) => {
              const distance = activeIndex >= 0 ? Math.abs(i - activeIndex) : -1;
              return (
                <span
                  key={item.id}
                  className="ui-toc__bar"
                  data-level={item.level}
                  data-active={activeId === item.id || undefined}
                  data-near={distance === 1 || undefined}
                />
              );
            })}
          </span>
          <div className="ui-toc__panel">{list}</div>
        </>
      ) : (
        list
      )}
    </nav>
  );
}
