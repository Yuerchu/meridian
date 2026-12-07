"use client";

import type { DragControls } from "motion/react";
import { animate, motion, useDragControls, useMotionValue, useMotionValueEvent } from "motion/react";
import type { ReactNode, Ref } from "react";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ModalOverlayProps } from "react-aria-components";
import { Button as AriaButton, Dialog as AriaDialog, Heading, Modal, ModalOverlay, OverlayTriggerStateContext } from "react-aria-components";
import { useStrings } from "../../lib/i18n";
import { XIcon } from "../../lib/icons";
import { useMotionTokens } from "../../lib/motion";
import { TextBlock } from "../../lib/text-block";
import { Button } from "../button/button";
import { useConfirm } from "../dialog/dialog";
import { drawerStrings } from "./drawer.strings";
import "./drawer.css";

export { DialogTrigger } from "react-aria-components";

/**
 * 从页面侧边或底部滑出的模态面板，适合展示详情、编辑表单或筛选条件，无需离开当前页面。
 *
 * @packageDocumentation
 * @category 弹层
 * @status 实验中
 */

export interface DrawerProps extends Omit<ModalOverlayProps, "children" | "className" | "style"> {
  /** 抽屉标题，打开后作为模态对话框的无障碍名称。 */
  heading: ReactNode;
  /** 标题行右侧、关闭按钮左侧的操作区（如模式切换、筛选或“在新窗口打开”按钮）；传入渲染函数时可接收 `close` 方法。 */
  headerActions?: ReactNode | ((opts: { close: () => void }) => ReactNode);
  /** 标题下方的辅助说明；传入纯文本时渲染为段落，传入元素时渲染为容器。 */
  description?: ReactNode;
  /** 抽屉主体内容，支持滚动；传入渲染函数时可接收 `close` 方法。 */
  children?: ReactNode | ((opts: { close: () => void }) => ReactNode);
  /** 固定在底部的操作区（如“取消”与“保存”按钮）；传入渲染函数时可接收 `close` 方法。 */
  footer?: ReactNode | ((opts: { close: () => void }) => ReactNode);
  /**
   * 正文区域内边距。`default` 保留标准留白；`none` 去掉正文内边距并在标题下加分隔线，适合贴边展示文件预览、代码或表格。
   * @default "default"
   */
  bodyPadding?: "default" | "none";
  /**
   * 滑出方向。
   * @default "right"
   */
  side?: "right" | "left" | "bottom";
  /**
   * 面板宽度（左右方向）或最大高度（底部方向）。左右方向下 sm 为 360px、md 为 480px、lg 为 640px；底部方向下对应视口高度的 40%、60%、85%。窄屏下左右抽屉会自动占满宽度。
   * @default "md"
   */
  size?: "sm" | "md" | "lg";
  /**
   * 是否存在未保存的修改；为 `true` 时，通过下滑、按 Esc、点击遮罩、关闭按钮或把手关闭前会先弹出确认框，取消后会保持打开并将底部抽屉弹回原位。
   * @default false
   */
  isDirty?: boolean;
  /**
   * 关闭前拦截钩子，返回 `false`（或解析为 `false` 的 Promise）会阻止关闭并将底部抽屉弹回原位。传入时优先生效，不再使用默认未保存确认框。
   */
  onBeforeClose?: () => boolean | Promise<boolean>;
  /** 附加到抽屉面板根元素的自定义类名。 */
  className?: string;
}

export interface DrawerHandleProps {
  /** 把手的无障碍名称；不传时使用默认文案（“拖动以关闭” / “Drag to close”）。 */
  "aria-label"?: string;
  /** 自定义类名。 */
  className?: string;
  /** 指向把手按钮元素的 ref。 */
  ref?: Ref<HTMLButtonElement>;
}

interface DrawerHandleContextValue {
  controls: DragControls | null;
  requestClose: () => Promise<boolean>;
  registerCustomHandle: () => () => void;
}

const DrawerHandleContext = createContext<DrawerHandleContextValue | null>(null);

/**
 * 抽屉拖动把手，可放置在抽屉内的任意位置。
 * 在可下拉关闭的底部抽屉中按住可向下拖拽，键盘聚焦后按 Enter 或空格会触发关闭（同样经过 `isDirty` / `onBeforeClose` 检查）。
 * 底部抽屉未手动渲染 `DrawerHandle` 时，会在顶部默认渲染一个。
 */
export function DrawerHandle({ "aria-label": ariaLabelProp, className, ref }: DrawerHandleProps) {
  const ctx = useContext(DrawerHandleContext);
  const t = useStrings(drawerStrings);
  const register = ctx?.registerCustomHandle;
  useEffect(() => register?.(), [register]);
  return (
    <DrawerHandleButton
      ref={ref}
      ariaLabel={ariaLabelProp ?? t.handleLabel}
      className={className ? `ui-drawer__handle ${className}` : "ui-drawer__handle"}
    />
  );
}

function DrawerHandleButton({
  ariaLabel,
  className,
  isDefault,
  ref,
}: {
  ariaLabel: string;
  className: string;
  isDefault?: boolean;
  ref?: Ref<HTMLButtonElement>;
}) {
  const ctx = useContext(DrawerHandleContext);
  const controls = ctx?.controls ?? null;
  return (
    <AriaButton
      ref={ref}
      className={className}
      aria-label={ariaLabel}
      data-default={isDefault || undefined}
      data-swipe={controls ? "" : undefined}
      onPointerDown={(e) => {
        if (!controls) return;
        e.stopPropagation();
        controls.start(e);
      }}
      onPress={(e) => {
        if (e.pointerType === "keyboard" || e.pointerType === "virtual" || !controls) {
          void ctx?.requestClose();
        }
      }}
    >
      <span className="ui-drawer__grip" aria-hidden="true" />
    </AriaButton>
  );
}

/**
 * 可配合 `DialogTrigger` 使用，或通过 `isOpen` 与 `onOpenChange` 受控显示。
 * 标题与底部操作区固定，仅中间主体区域滚动；点击遮罩或按 Esc 可关闭并恢复焦点。
 *
 * @promote isOpen, defaultOpen, onOpenChange, isDismissable, isKeyboardDismissDisabled
 */
export function Drawer({
  heading,
  headerActions,
  description,
  children,
  footer,
  bodyPadding = "default",
  side = "right",
  size = "md",
  isDismissable = true,
  isDirty = false,
  onBeforeClose,
  isOpen: isOpenProp,
  defaultOpen,
  onOpenChange: onOpenChangeProp,
  className,
  ...props
}: DrawerProps) {
  const t = useStrings(drawerStrings);
  const descriptionId = useId();
  const parentState = useContext(OverlayTriggerStateContext);
  const isControlled = isOpenProp !== undefined;
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen ?? false);
  const effectiveOpen = isControlled ? isOpenProp : parentState ? parentState.isOpen : uncontrolledOpen;
  const effectiveOpenRef = useRef(effectiveOpen);
  effectiveOpenRef.current = effectiveOpen;

  const [confirm, confirmDialog] = useConfirm();
  const closingRef = useRef(false);
  const hasGuard = Boolean(onBeforeClose || isDirty);

  const commitClose = useCallback(() => {
    if (isControlled) {
      onOpenChangeProp?.(false);
    } else if (parentState) {
      parentState.close();
      onOpenChangeProp?.(false);
    } else {
      setUncontrolledOpen(false);
      onOpenChangeProp?.(false);
    }
  }, [isControlled, onOpenChangeProp, parentState]);

  const requestClose = useCallback(async (): Promise<boolean> => {
    if (closingRef.current) return false;
    if (!hasGuard) {
      commitClose();
      return true;
    }
    closingRef.current = true;
    try {
      const allowed = onBeforeClose
        ? Boolean(await onBeforeClose())
        : await confirm({
            heading: t.unsavedHeading,
            description: t.unsavedDescription,
            confirmLabel: t.unsavedDiscard,
            cancelLabel: t.unsavedKeep,
            tone: "danger",
          });
      if (allowed) {
        commitClose();
        return true;
      }
      return false;
    } finally {
      closingRef.current = false;
    }
  }, [hasGuard, commitClose, onBeforeClose, confirm, t]);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (next) {
        if (!isControlled && !parentState) setUncontrolledOpen(true);
        onOpenChangeProp?.(true);
        return;
      }
      void requestClose();
    },
    [isControlled, parentState, onOpenChangeProp, requestClose],
  );

  const [customHandles, setCustomHandles] = useState(0);
  const registerCustomHandle = useCallback(() => {
    setCustomHandles((count) => count + 1);
    return () => setCustomHandles((count) => Math.max(0, count - 1));
  }, []);

  const swipeable = side === "bottom" && isDismissable;
  const sheetClass = className ? `ui-drawer ${className}` : "ui-drawer";
  const staticHandleContext = useMemo<DrawerHandleContextValue>(
    () => ({ controls: null, requestClose, registerCustomHandle }),
    [requestClose, registerCustomHandle],
  );

  const dialog = (
    <AriaDialog className="ui-drawer__dialog" aria-describedby={description ? descriptionId : undefined}>
      {({ close }) => {
        const actions = typeof headerActions === "function" ? headerActions({ close }) : headerActions;
        return (
          <>
            <DrawerHeader swipeable={swipeable}>
              <div className="ui-drawer__header-row">
                <Heading slot="title" className="ui-drawer__title">
                  {heading}
                </Heading>
                {actions ? <div className="ui-drawer__header-actions">{actions}</div> : null}
              </div>
              {description ? (
                <TextBlock id={descriptionId} className="ui-drawer__description">
                  {description}
                </TextBlock>
              ) : null}
            </DrawerHeader>
            <div className="ui-drawer__body">{typeof children === "function" ? children({ close }) : children}</div>
            {footer ? <div className="ui-drawer__footer">{typeof footer === "function" ? footer({ close }) : footer}</div> : null}
            {/* 视觉上在右上角，DOM 里放最后：Tab 先进入内容，最后才到关闭按钮与默认把手（同 Dialog） */}
            <Button className="ui-drawer__close" variant="ghost" size="sm" icon={<XIcon />} aria-label={t.close} onPress={close} />
            {swipeable && customHandles === 0 ? (
              <DrawerHandleButton ariaLabel={t.handleLabel} className="ui-drawer__handle" isDefault />
            ) : null}
          </>
        );
      }}
    </AriaDialog>
  );

  return (
    <>
      <ModalOverlay
        {...props}
        isOpen={effectiveOpen}
        onOpenChange={handleOpenChange}
        isDismissable={isDismissable}
        className="ui-drawer-overlay"
        data-side={side}
      >
        {swipeable ? (
          <SwipeSheet
            className={sheetClass}
            size={size}
            bodyPadding={bodyPadding}
            isOpenRef={effectiveOpenRef}
            onRequestClose={requestClose}
            registerCustomHandle={registerCustomHandle}
          >
            {dialog}
          </SwipeSheet>
        ) : (
          <DrawerHandleContext value={staticHandleContext}>
            <Modal className={sheetClass} data-side={side} data-size={size} data-body-padding={bodyPadding}>
              {dialog}
            </Modal>
          </DrawerHandleContext>
        )}
      </ModalOverlay>
      {confirmDialog}
    </>
  );
}

/** 往上拖的阻力：手指移动多少，抽屉只跟着动这么多倍 */
const PULL_ELASTIC = 0.06;

const MotionModal = motion.create(Modal);

/**
 * 底部抽屉：可以按住把手或标题区往下拖（Motion 的 drag）。抽屉跟着手指走，遮罩跟着变淡；拖过一半，或者快速往下一甩，松手会请求关闭；
 * 允许关闭时从当前位置接着滑出去（退场动画用的是 translate，拖动用的是 transform，两个叠在一起）；被拒绝或未达阈值时弹回原位（springGesture）。
 * 往上拖有阻力。指针负责拖拽，键盘可通过把手或 Esc、关闭按钮触发关闭。
 */
function SwipeSheet({
  className,
  size,
  bodyPadding,
  isOpenRef,
  onRequestClose,
  registerCustomHandle,
  children,
}: {
  className: string;
  size: string;
  bodyPadding: "default" | "none";
  isOpenRef: { current: boolean };
  onRequestClose: () => Promise<boolean>;
  registerCustomHandle: () => () => void;
  children: ReactNode;
}) {
  const m = useMotionTokens();
  const controls = useDragControls();
  const y = useMotionValue(0);
  const ref = useRef<HTMLDivElement>(null);
  const overlay = () => ref.current?.closest<HTMLElement>(".ui-drawer-overlay") ?? null;
  // 遮罩跟着拖动的距离变淡（只淡化背景色，见 CSS）
  useMotionValueEvent(y, "change", (v) => {
    const sheet = ref.current;
    if (sheet) overlay()?.style.setProperty("--ui-drawer-drag-progress", String(Math.max(0, v) / sheet.offsetHeight));
  });
  const setDragging = (on: boolean) => {
    for (const el of [ref.current, overlay()]) {
      if (on) el?.setAttribute("data-dragging", "");
      else el?.removeAttribute("data-dragging");
    }
  };
  const handleContext = useMemo<DrawerHandleContextValue>(
    () => ({ controls, requestClose: onRequestClose, registerCustomHandle }),
    [controls, onRequestClose, registerCustomHandle],
  );
  return (
    <DrawerHandleContext value={handleContext}>
      <MotionModal
        ref={ref}
        className={className}
        data-side="bottom"
        data-size={size}
        data-body-padding={bodyPadding}
        style={{ y }}
        drag="y"
        dragListener={false}
        dragControls={controls}
        dragConstraints={{ top: 0, bottom: 0 }}
        dragElastic={{ top: PULL_ELASTIC, bottom: 1 }}
        dragMomentum={false}
        onDragStart={() => setDragging(true)}
        // Motion 松手时先播自己的回弹，下一帧才调这里：在同一个 y 上接着播，接管它
        onDragEnd={(_, info) => {
          setDragging(false);
          const dy = y.get();
          const height = ref.current?.offsetHeight ?? 0;
          if (dy > height / 2 || (info.velocity.y > 500 && dy > 24)) {
            // 停在当前位置等待关闭结果；确认关闭后退场动画从这里接着滑出去，拒绝关闭时弹回原位
            y.stop();
            void onRequestClose().then((closed) => {
              if (!closed) {
                void animate(y, 0, m.springGesture);
                return;
              }
              requestAnimationFrame(() => {
                if (ref.current && isOpenRef.current) {
                  void animate(y, 0, m.springGesture);
                }
              });
            });
            return;
          }
          void animate(y, 0, m.springGesture);
        }}
      >
        {children}
      </MotionModal>
    </DrawerHandleContext>
  );
}

/** 标题区。底部抽屉时按下就交给 SwipeSheet 开始拖 */
function DrawerHeader({ swipeable, children }: { swipeable: boolean; children: ReactNode }) {
  const ctx = useContext(DrawerHandleContext);
  const controls = ctx?.controls ?? null;
  if (!swipeable) return <div className="ui-drawer__header">{children}</div>;
  return (
    // eslint-disable-next-line ui/no-raw-interactive -- 拖动手势的起点，不是按钮；键盘用把手、Esc 或关闭按钮关掉抽屉
    <div
      className="ui-drawer__header"
      data-swipe=""
      onPointerDown={(e) => {
        if ((e.target as Element).closest("button, a, input, select, textarea, [role='button'], [role='tab']")) return;
        controls?.start(e);
      }}
    >
      {children}
    </div>
  );
}
