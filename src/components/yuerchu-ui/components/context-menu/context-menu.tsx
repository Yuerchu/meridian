"use client";

import type {
  DOMAttributes,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactElement,
  ReactNode,
  TouchEvent as ReactTouchEvent,
} from "react";
import { cloneElement, useCallback, useEffect, useId, useRef, useState } from "react";
import {
  MenuContext,
  MenuTrigger,
  OverlayTriggerStateContext,
  PopoverContext,
  Pressable,
  Provider,
  RootMenuTriggerStateContext,
} from "react-aria-components";
import { useMenuTriggerState } from "react-stately";
import "./context-menu.css";

/**
 * 在目标元素或任意容器区域上通过鼠标右键、触屏长按或键盘快捷键打开操作菜单。
 * 菜单外观与交互沿用 `Menu`，界面中仍需为关键操作保留显式的按钮或常规菜单入口。
 *
 * @packageDocumentation
 * @category 弹层
 * @status 实验中
 */

export interface ContextMenuTriggerRenderProps {
  /** 右键打开菜单的处理函数；若调用方已在自己的 `onContextMenu` 里执行 `preventDefault()`，会自动放弃打开。 */
  onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
  /** 键盘快捷键处理函数（聚焦容器内部元素时支持 `Shift + F10` 与 `ContextMenu` 键）。 */
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  /** 触屏长按起点（仅 `touchBehavior="menu"` 时提供）。 */
  onTouchStart?: (event: ReactTouchEvent<HTMLElement>) => void;
  /** 触屏长按移动取消（仅 `touchBehavior="menu"` 时提供）。 */
  onTouchMove?: (event: ReactTouchEvent<HTMLElement>) => void;
  /** 触屏长按抬起清理（仅 `touchBehavior="menu"` 时提供）。 */
  onTouchEnd?: (event: ReactTouchEvent<HTMLElement>) => void;
  /** 触屏长按中断清理（仅 `touchBehavior="menu"` 时提供）。 */
  onTouchCancel?: (event: ReactTouchEvent<HTMLElement>) => void;
  /** 标记该区域已接入自定义右键菜单，供 `useNativeContextMenuGuard` 识别。 */
  "data-context-menu-trigger": "";
  /** 触屏长按行为标记，CSS 据此决定是否在粗指针设备上抑制系统长按选词。 */
  "data-touch-behavior": "menu" | "native";
}

type TupleTargetElement = ReactElement<{
  id?: string;
  className?: string;
  onContextMenu?: (event: ReactMouseEvent<HTMLElement>) => void;
  "data-context-menu-trigger"?: "";
  "data-touch-behavior"?: "menu" | "native";
}>;

export interface ContextMenuTriggerProps {
  /**
   * 两种用法：
   * 1. 传入 `[target, menu]` 元组，其中 `target` 为可聚焦的交互元素（如 `Button` 或 `Link`）；
   * 2. 配合 `render` 属性使用时，直接传入 `Menu` 作为唯一子元素，由 `render(props)` 将事件挂到任意容器上（不强制可聚焦、不额外加 `tabIndex`）。
   */
  children: [TupleTargetElement, ReactElement] | ReactElement;
  /**
   * 任意容器触发区的渲染函数，接收需挂载的事件与标记属性。
   * 适合消息列表、侧栏整行、画布或包含输入框的容器：不会把整块变成 Tab 停靠点，也不会禁用桌面端文字选择。
   */
  render?: (props: ContextMenuTriggerRenderProps) => ReactNode;
  /**
   * 粗指针（触屏）设备上的长按行为：`menu` 由组件接管长按打开自定义菜单；`native` 让给浏览器或系统原生长按菜单（复制、粘贴、选词）。
   * @default "menu"
   */
  touchBehavior?: "menu" | "native";
  /** 是否打开菜单（受控）。 */
  isOpen?: boolean;
  /** 菜单打开或关闭状态变化时的回调。 */
  onOpenChange?: (isOpen: boolean) => void;
}

const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP = 10;
const EDITABLE_SELECTOR = 'input, textarea, [contenteditable=""], [contenteditable="true"], [role="textbox"], [data-native-context-menu]';

function isCoarsePointer(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(pointer: coarse)").matches);
}

/**
 * 在桌面端 WebView（如 Tauri / Electron）中屏蔽未挂右键菜单区域的浏览器原生菜单；
 * 自动放行输入框、可编辑区域、带 `data-native-context-menu` 标记的区域与触屏粗指针设备。
 */
export function useNativeContextMenuGuard(enabled = true) {
  useEffect(() => {
    if (!enabled || typeof document === "undefined") return;
    const onContextMenu = (event: MouseEvent) => {
      if (event.defaultPrevented) return;
      if (isCoarsePointer()) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(EDITABLE_SELECTOR)) return;
      event.preventDefault();
    };
    document.addEventListener("contextmenu", onContextMenu);
    return () => document.removeEventListener("contextmenu", onContextMenu);
  }, [enabled]);
}

function FloatingContextMenu({
  menu,
  labelledBy,
  touchBehavior,
  isOpen,
  onOpenChange,
  renderTrigger,
}: {
  menu: ReactElement;
  labelledBy?: string;
  touchBehavior: "menu" | "native";
  isOpen?: boolean;
  onOpenChange?: (isOpen: boolean) => void;
  renderTrigger: (props: ContextMenuTriggerRenderProps) => ReactNode;
}) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const restoreElRef = useRef<HTMLElement | null>(null);
  const savedRangesRef = useRef<Range[]>([]);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const touchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchOriginRef = useRef<{ x: number; y: number } | null>(null);

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) savedRangesRef.current = [];
      onOpenChange?.(open);
      if (!open && restoreElRef.current) {
        const el = restoreElRef.current;
        restoreElRef.current = null;
        requestAnimationFrame(() => el.focus());
      }
    },
    [onOpenChange],
  );

  const state = useMenuTriggerState({ isOpen, onOpenChange: handleOpenChange });

  // 菜单打开并接管焦点后，若浏览器因此清掉了正文文字选区，将之前记下的非编辑选区恢复（不抢回菜单焦点）
  useEffect(() => {
    if (!state.isOpen || savedRangesRef.current.length === 0) return;
    const ranges = savedRangesRef.current;
    const restore = () => {
      const sel = window.getSelection();
      if (!sel || !sel.isCollapsed) return;
      sel.removeAllRanges();
      for (const range of ranges) {
        try {
          sel.addRange(range);
        } catch {
          // 节点已被卸载时忽略
        }
      }
    };
    restore();
    const frame = requestAnimationFrame(restore);
    return () => cancelAnimationFrame(frame);
  }, [state.isOpen]);

  const openAt = useCallback(
    (x: number, y: number, restoreEl: HTMLElement | null = null) => {
      savedRangesRef.current = [];
      const sel = typeof window !== "undefined" ? window.getSelection() : null;
      if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
        for (let i = 0; i < sel.rangeCount; i++) savedRangesRef.current.push(sel.getRangeAt(i).cloneRange());
      }
      restoreElRef.current = restoreEl;
      setPos({ x, y });
      state.open(null);
    },
    [state],
  );

  const clearLongPress = useCallback(() => {
    if (touchTimerRef.current !== null) {
      clearTimeout(touchTimerRef.current);
      touchTimerRef.current = null;
    }
    touchOriginRef.current = null;
  }, []);

  useEffect(() => clearLongPress, [clearLongPress]);

  const onContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
      if (event.defaultPrevented) return;
      if (touchBehavior === "native" && isCoarsePointer()) return;
      event.preventDefault();
      openAt(event.clientX, event.clientY);
    },
    [touchBehavior, openAt],
  );

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (event.defaultPrevented) return;
      const isTriggerKey = event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
      if (!isTriggerKey) return;
      event.preventDefault();
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const anchorEl = active && event.currentTarget.contains(active) ? active : event.currentTarget;
      const rect = anchorEl.getBoundingClientRect();
      openAt(rect.left + rect.width / 2, rect.top + rect.height / 2, active);
    },
    [openAt],
  );

  const onTouchStart = useCallback(
    (event: ReactTouchEvent<HTMLElement>) => {
      if (touchBehavior === "native" || event.touches.length !== 1) return;
      const touch = event.touches[0]!;
      touchOriginRef.current = { x: touch.clientX, y: touch.clientY };
      clearLongPress();
      touchOriginRef.current = { x: touch.clientX, y: touch.clientY };
      touchTimerRef.current = setTimeout(() => {
        touchTimerRef.current = null;
        openAt(touch.clientX, touch.clientY);
      }, LONG_PRESS_MS);
    },
    [touchBehavior, clearLongPress, openAt],
  );

  const onTouchMove = useCallback(
    (event: ReactTouchEvent<HTMLElement>) => {
      const origin = touchOriginRef.current;
      const touch = event.touches[0];
      if (!origin || !touch) return;
      if (Math.hypot(touch.clientX - origin.x, touch.clientY - origin.y) > LONG_PRESS_SLOP) {
        clearLongPress();
      }
    },
    [clearLongPress],
  );

  const triggerProps: ContextMenuTriggerRenderProps = {
    onContextMenu,
    onKeyDown,
    ...(touchBehavior === "menu"
      ? {
          onTouchStart,
          onTouchMove,
          onTouchEnd: clearLongPress,
          onTouchCancel: clearLongPress,
        }
      : null),
    "data-context-menu-trigger": "",
    "data-touch-behavior": touchBehavior,
  };

  return (
    <>
      {renderTrigger(triggerProps)}
      <span ref={anchorRef} className="ui-context-menu-anchor" aria-hidden="true" style={{ left: pos.x, top: pos.y }} />
      <Provider
        values={[
          [OverlayTriggerStateContext, state],
          [RootMenuTriggerStateContext, state],
          [
            MenuContext,
            {
              ref: scrollRef,
              autoFocus: state.focusStrategy ?? true,
              onClose: state.close,
              ...(labelledBy ? { "aria-labelledby": labelledBy } : null),
            },
          ],
          [
            PopoverContext,
            {
              trigger: "MenuTrigger",
              triggerRef: anchorRef,
              scrollRef,
              placement: "bottom start",
              offset: 0,
              // 非模态弹层：不给背景加 inert，保留页面上已划选的文字选区（右键复制选中文本）
              isNonModal: true,
              ...(labelledBy ? { "aria-labelledby": labelledBy } : null),
            },
          ],
        ]}
      >
        {menu}
      </Provider>
    </>
  );
}

/**
 * 右键菜单触发器，支持鼠标右键、触屏长按以及键盘 `Shift + F10` / `ContextMenu` 键。
 * 既支持 `[target, menu]` 快捷元组（目标为按钮/链接等可聚焦元素），也支持 `render` 渲染函数将触发区挂到任意非聚焦容器上，并允许调用方通过 `preventDefault()` 否决打开或用 `touchBehavior="native"` 让给原生长按菜单。
 */
export function ContextMenuTrigger({ children, render, touchBehavior = "menu", isOpen, onOpenChange }: ContextMenuTriggerProps) {
  const targetId = useId();

  // render 形态：把事件交给任意容器，不包裹 Pressable，不强加 tabIndex 或桌面端 user-select: none
  if (render) {
    const menu = Array.isArray(children) ? children[1] : children;
    return (
      <FloatingContextMenu
        menu={menu}
        touchBehavior={touchBehavior}
        isOpen={isOpen}
        onOpenChange={onOpenChange}
        renderTrigger={render}
      />
    );
  }

  const [target, menu] = children as [TupleTargetElement, ReactElement];
  const className = [target.props.className, "ui-context-menu-target"].filter(Boolean).join(" ");

  // 元组形态下若目标自带 onContextMenu（可能否决打开）或设置 touchBehavior="native"，走自定义触发器保证调用方先执行
  if (touchBehavior === "native" || target.props.onContextMenu) {
    const id = target.props.id ?? targetId;
    const userOnContextMenu = target.props.onContextMenu;
    return (
      <FloatingContextMenu
        menu={menu}
        labelledBy={id}
        touchBehavior={touchBehavior}
        isOpen={isOpen}
        onOpenChange={onOpenChange}
        renderTrigger={(triggerProps) =>
          cloneElement(target, {
            id,
            className,
            ...triggerProps,
            onContextMenu: (event: ReactMouseEvent<HTMLElement>) => {
              userOnContextMenu?.(event);
              triggerProps.onContextMenu(event);
            },
          })
        }
      />
    );
  }

  return (
    <MenuTrigger trigger="contextMenu" isOpen={isOpen} onOpenChange={onOpenChange}>
      {/* Pressable 的类型只接受原生元素；Button、Link 这类组件同样会把属性和 ref 传到原生元素上 */}
      <Pressable>
        {cloneElement(target, {
          className,
          "data-context-menu-trigger": "",
          "data-touch-behavior": touchBehavior,
        }) as ReactElement<DOMAttributes<Element>, string>}
      </Pressable>
      {menu}
    </MenuTrigger>
  );
}
