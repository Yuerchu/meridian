"use client";

import type { RefObject } from "react";
import { useLayoutEffect } from "react";

export interface ScrollEdgesOptions {
  /**
   * 监听的滚动方向：`horizontal` 写 `data-overflow-start / end`，
   * `vertical` 写 `data-overflow-top / bottom`，`both` 同时写两个方向。
   * @default "horizontal"
   */
  orientation?: "horizontal" | "vertical" | "both";
  /**
   * 是否启用监听；关闭时会清理已写入的属性和变量。
   * @default true
   */
  enabled?: boolean;
}

/**
 * 滚动容器的"还有内容"提示：内容超出时，在元素上写对应的 `data-overflow-*` 属性与 `--ui-scroll-overflow-*` 像素变量，
 * CSS 据此给边缘加渐隐。直接改属性和变量，不触发重新渲染。
 * 横向按书写方向算：RTL 时 start 在右边。
 */
export function useScrollEdges(ref: RefObject<HTMLElement | null>, options: ScrollEdgesOptions = {}) {
  const { orientation = "horizontal", enabled = true } = options;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const clear = () => {
      el.removeAttribute("data-overflow-start");
      el.removeAttribute("data-overflow-end");
      el.removeAttribute("data-overflow-top");
      el.removeAttribute("data-overflow-bottom");
      el.style.removeProperty("--ui-scroll-overflow-start");
      el.style.removeProperty("--ui-scroll-overflow-end");
      el.style.removeProperty("--ui-scroll-overflow-top");
      el.style.removeProperty("--ui-scroll-overflow-bottom");
    };
    if (!enabled) {
      clear();
      return;
    }
    const horizontal = orientation === "horizontal" || orientation === "both";
    const vertical = orientation === "vertical" || orientation === "both";
    const update = () => {
      if (horizontal) {
        // RTL 时 scrollLeft 是 0 到负数：取绝对值就是离开头的距离
        const fromStart = Math.abs(el.scrollLeft);
        const maxX = Math.max(0, el.scrollWidth - el.clientWidth);
        const toEnd = Math.max(0, maxX - fromStart);
        // 留 1px 余量：缩放时 scrollLeft / scrollTop 可能是小数
        el.toggleAttribute("data-overflow-start", fromStart > 1);
        el.toggleAttribute("data-overflow-end", toEnd > 1);
        el.style.setProperty("--ui-scroll-overflow-start", `${Math.round(fromStart)}px`);
        el.style.setProperty("--ui-scroll-overflow-end", `${Math.round(toEnd)}px`);
      }
      if (vertical) {
        const fromTop = Math.max(0, el.scrollTop);
        const maxY = Math.max(0, el.scrollHeight - el.clientHeight);
        const toBottom = Math.max(0, maxY - fromTop);
        el.toggleAttribute("data-overflow-top", fromTop > 1);
        el.toggleAttribute("data-overflow-bottom", toBottom > 1);
        el.style.setProperty("--ui-scroll-overflow-top", `${Math.round(fromTop)}px`);
        el.style.setProperty("--ui-scroll-overflow-bottom", `${Math.round(toBottom)}px`);
      }
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const size = new ResizeObserver(update);
    size.observe(el);
    for (const child of el.children) size.observe(child);
    const children = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof Element) size.observe(node);
        }
        for (const node of record.removedNodes) {
          if (node instanceof Element) size.unobserve(node);
        }
      }
      update();
    });
    children.observe(el, { childList: true });
    return () => {
      el.removeEventListener("scroll", update);
      size.disconnect();
      children.disconnect();
      clear();
    };
  }, [ref, orientation, enabled]);
}

/**
 * 把滚动容器里 selector 匹配的元素滚进可见范围（只动这个容器，不像 scrollIntoView 那样连页面一起滚）。
 * 元素已经完整可见时不动。
 */
export function scrollIntoContainer(container: HTMLElement, item: HTMLElement, margin = 0) {
  const c = container.getBoundingClientRect();
  const r = item.getBoundingClientRect();
  if (r.left < c.left + margin) container.scrollLeft -= c.left + margin - r.left;
  else if (r.right > c.right - margin) container.scrollLeft += r.right - (c.right - margin);
}

/**
 * 横向滚动的选项条（Tabs、SegmentedControl）：放不下时，把选中的、聚焦的选项滚进可见范围，两边留出 margin（渐隐的宽度）。
 * 选中变化包括点击、方向键和受控的值；焦点和选中分开时（手动激活）跟着焦点。
 */
export function useRevealSelected(
  ref: RefObject<HTMLElement | null>,
  { item, selected, attribute, margin = 0 }: { item: string; selected: string; attribute: string; margin?: number },
) {
  useLayoutEffect(() => {
    const scroller = ref.current;
    if (!scroller) return;
    const reveal = (el: Element | null) => {
      if (el instanceof HTMLElement && scroller.scrollWidth > scroller.clientWidth) scrollIntoContainer(scroller, el, margin);
    };
    reveal(scroller.querySelector(selected));
    const selection = new MutationObserver((records) => {
      for (const r of records) if (r.target instanceof Element && r.target.matches(selected)) reveal(r.target);
    });
    selection.observe(scroller, { subtree: true, attributes: true, attributeFilter: [attribute] });
    const onFocus = (e: FocusEvent) => reveal((e.target as Element).closest(item));
    scroller.addEventListener("focusin", onFocus);
    return () => {
      selection.disconnect();
      scroller.removeEventListener("focusin", onFocus);
    };
  }, [ref, item, selected, attribute, margin]);
}
