"use client";

import type { ReactNode, Ref, RefObject } from "react";
import { useContext, useRef } from "react";
import type { ButtonProps as AriaButtonProps, SelectProps as AriaSelectProps, ValidationResult } from "react-aria-components";
import {
  Button as AriaButton,
  ButtonContext,
  Dialog as AriaDialog,
  Heading,
  Modal,
  ModalOverlay,
  Select as AriaSelect,
  SelectStateContext,
  SelectValue,
} from "react-aria-components";
import { announce } from "../../lib/announce";
import { withUiClass } from "../../lib/class-name";
import type { ControlVariant } from "../../lib/control-variant";
import { ControlLabelContext, useControlVariant, useNarrowViewport } from "../../lib/control-variant";
import { useStrings } from "../../lib/i18n";
import { ChevronDownIcon, ChevronsUpDownIcon, XIcon } from "../../lib/icons";
import { Button } from "../button/button";
import { Description, FieldError, Label } from "../field/field";
import { ListBox } from "../listbox/listbox";
import { Popover } from "../popover/popover";
import { selectStrings } from "./select.strings";
import "./select.css";

/**
 * 下拉选择器，用于从一组固定选项中进行单选或多选，配合 `ListBoxItem` 和 `ListBoxSection` 组织列表项。
 *
 * @packageDocumentation
 * @category 表单
 * @status 实验中
 */

/** Select 只支持单选和多选（没有 "none"） */
type SelectMode = "single" | "multiple";

/** 下拉选择器的外观形态：`outline` 为带边框触发器，`inline` 为无外框行内选择器。 */
export type SelectVariant = ControlVariant;

/** 窄屏下的选项弹层形态：`popover` 保持贴近触发器的轻量浮层，`sheet` 切换为底部弹出选择面板。 */
export type SelectMobile = "popover" | "sheet";

export interface SelectProps<T extends object, M extends SelectMode = "single">
  extends Omit<AriaSelectProps<T, M>, "children" | "items"> {
  /** 可见标签；需要隐藏可见标签时请传入 `aria-label`。 */
  label?: ReactNode;
  /** 下拉框下方的辅助说明文字。 */
  description?: ReactNode;
  /** 校验失败时显示的错误信息。 */
  errorMessage?: string | ((validation: ValidationResult) => string);
  /**
   * 控件外观形态：`outline` 为独立带边框触发器，`inline` 为无外框行内选择器；放入 `SettingsRow` 时默认采用 `inline`，显式传入时以传入值为准。
   * @default "outline"
   */
  variant?: SelectVariant;
  /**
   * 窄屏（小于 640px）打开选项列表时的呈现方式：`popover` 保持轻量浮层，`sheet` 切换为底部选择面板。
   * @default "popover"
   */
  mobile?: SelectMobile;
  /**
   * 控件尺寸，对应高度 `--control-sm`、`--control-md`、`--control-lg`，触屏设备会自动增加点击高度。
   * @default "md"
   */
  size?: "sm" | "md" | "lg";
  /** 选项数据源，仅在配合渲染函数形式的 `children` 时需要传入。 */
  items?: Iterable<T>;
  /** 选项内容，可直接传入静态 `ListBoxItem` / `ListBoxSection`，或配合 `items` 传入渲染函数。 */
  children?: ReactNode | ((item: T) => ReactNode);
  /**
   * 有选中值时是否在右侧显示清除按钮（不进入 `Tab` 键序，键盘用户在触发器上按 `Delete` 或 `Backspace` 即可清除）。
   * @default false
   */
  isClearable?: boolean;
  /** 指向根元素。 */
  ref?: Ref<HTMLDivElement>;
}

/**
 * 下拉选择器，基于 React Aria `Select` 封装。内置隐藏原生 `select` 以支持表单提交与自动填充，设置 `selectionMode="multiple"` 可开启多选。
 *
 * @promote selectedKey, defaultSelectedKey, onSelectionChange, selectionMode, placeholder, variant, mobile, isRequired, isInvalid, isDisabled, disabledKeys, name, autoComplete
 */
export function Select<T extends object, M extends SelectMode = "single">({
  label,
  description,
  errorMessage,
  variant,
  mobile = "popover",
  size = "md",
  items,
  children,
  isClearable = false,
  className,
  ...props
}: SelectProps<T, M>) {
  const t = useStrings(selectStrings);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const resolvedVariant = useControlVariant(variant);
  const inheritedLabel = useContext(ControlLabelContext);
  const useSheet = useNarrowViewport(mobile === "sheet");
  const sheetHeading = label ?? inheritedLabel;
  return (
    <AriaSelect<T, M>
      {...props}
      className={withUiClass("ui-select", className)}
      data-size={size}
      data-variant={resolvedVariant}
      data-mobile={mobile}
    >
      {label ? <Label>{label}</Label> : null}
      <div className="ui-select__control">
        <SelectTrigger triggerRef={triggerRef} isClearable={isClearable} variant={resolvedVariant} />
        {isClearable && !props.isDisabled ? <SelectClear triggerRef={triggerRef} /> : null}
      </div>
      {description ? <Description>{description}</Description> : null}
      <FieldError>{errorMessage}</FieldError>
      {useSheet ? (
        <SelectSheet
          heading={sheetHeading}
          ariaLabel={props["aria-label"] ?? t.options}
          actionLabel={props.selectionMode === "multiple" ? t.done : t.cancel}
          items={items}
        >
          {children}
        </SelectSheet>
      ) : (
        <Popover className="ui-select__popover" placement={resolvedVariant === "inline" ? "bottom end" : undefined}>
          <ListBox items={items}>{children}</ListBox>
        </Popover>
      )}
    </AriaSelect>
  );
}

function SelectSheet<T extends object>({
  heading,
  ariaLabel,
  actionLabel,
  items,
  children,
}: {
  heading: ReactNode;
  ariaLabel: string;
  actionLabel: string;
  items?: Iterable<T>;
  children?: ReactNode | ((item: T) => ReactNode);
}) {
  const state = useContext(SelectStateContext);
  // React Aria 在 CollectionBuilder 阶段尚未挂载 SelectInner，先返回 ListBox 让 Select 收集选项集合
  if (!state) return <ListBox items={items}>{children}</ListBox>;
  return (
    <ModalOverlay isDismissable className="ui-select__sheet-overlay">
      <Modal className="ui-select__sheet">
        <AriaDialog className="ui-select__sheet-dialog" aria-label={heading ? undefined : ariaLabel}>
          {({ close }) => (
            <>
              {heading ? (
                <div className="ui-select__sheet-header">
                  <Heading slot="title" className="ui-select__sheet-title">
                    {heading}
                  </Heading>
                </div>
              ) : null}
              <div className="ui-select__sheet-body">
                <ListBox items={items}>{children}</ListBox>
              </div>
              <div className="ui-select__sheet-footer">
                {/* 清空 Select 透传给触发器的 ButtonContext，避免干扰底部操作按钮的 ARIA 与按下事件 */}
                <ButtonContext.Provider value={{}}>
                  <Button variant="secondary" className="ui-select__sheet-action" onPress={close}>
                    {actionLabel}
                  </Button>
                </ButtonContext.Provider>
              </div>
            </>
          )}
        </AriaDialog>
      </Modal>
    </ModalOverlay>
  );
}

function hasValue(value: unknown) {
  return Array.isArray(value) ? value.length > 0 : value != null;
}

function clear(state: { value: unknown; setValue(value: null | readonly never[]): void }, message: string) {
  state.setValue(Array.isArray(state.value) ? [] : null);
  announce(message);
}

function SelectTrigger({
  triggerRef,
  isClearable,
  variant,
}: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  isClearable: boolean;
  variant: SelectVariant;
}) {
  const t = useStrings(selectStrings);
  const state = useContext(SelectStateContext);
  const clearable = isClearable && state !== null && hasValue(state.value);
  return (
    <AriaButton
      ref={triggerRef}
      className="ui-select__trigger"
      data-clearable={clearable || undefined}
      onKeyDown={(e) => {
        if (clearable && (e.key === "Delete" || e.key === "Backspace")) clear(state, t.cleared);
        else e.continuePropagation();
      }}
    >
      <SelectValue className="ui-select__value" />
      <span className="ui-select__chevron" aria-hidden="true">
        {variant === "inline" ? <ChevronsUpDownIcon /> : <ChevronDownIcon />}
      </span>
    </AriaButton>
  );
}

/** 清除按钮：放在触发器外面（按钮里不能套按钮），叠在箭头左边 */
function SelectClear({ triggerRef }: { triggerRef: RefObject<HTMLButtonElement | null> }) {
  const t = useStrings(selectStrings);
  const state = useContext(SelectStateContext);
  if (!state || !hasValue(state.value)) return null;
  return (
    // 换掉 Select 给触发器准备的 ButtonContext，并像 SearchField 的清除按钮一样不进 Tab 顺序
    <ButtonContext.Provider value={{ excludeFromTabOrder: true } as AriaButtonProps}>
      <Button
        className="ui-select__clear"
        variant="ghost"
        size="sm"
        icon={<XIcon />}
        aria-label={t.clear}
        onPress={() => {
          clear(state, t.cleared);
          triggerRef.current?.focus();
        }}
      />
    </ButtonContext.Provider>
  );
}
