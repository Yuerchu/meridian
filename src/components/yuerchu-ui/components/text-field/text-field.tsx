"use client";

import type { ReactNode, Ref } from "react";
import { useContext, useEffect, useId, useRef, useState } from "react";
import { mergeRefs } from "react-aria";
import type { InputProps as AriaInputProps, TextFieldProps as AriaTextFieldProps, ValidationResult } from "react-aria-components";
import {
  Button as AriaButton,
  Dialog as AriaDialog,
  Heading,
  Input as AriaInput,
  Modal,
  ModalOverlay,
  TextField as AriaTextField,
  TextFieldContext,
} from "react-aria-components";
import { withUiClass } from "../../lib/class-name";
import { ControlDescriptionContext, ControlLabelContext, useNarrowViewport } from "../../lib/control-variant";
import { useStrings } from "../../lib/i18n";
import { ChevronRightIcon } from "../../lib/icons";
import { isImeComposing } from "../../lib/ime";
import { Button } from "../button/button";
import { Description, FieldError, Label } from "../field/field";
import { textFieldStrings } from "./text-field.strings";
import "./text-field.css";

/**
 * 带标签、格式提示与校验反馈的单行文本输入框，支持前缀、后缀与装饰图标。
 *
 * @packageDocumentation
 * @category 表单
 * @status 实验中
 */

/** 窄屏下的输入交互方式：`input` 直接内联输入，`sheet` 显示为摘要触发行、点击后在底部弹出面板中编辑。 */
export type TextFieldMobile = "input" | "sheet";

export interface TextFieldProps extends Omit<AriaTextFieldProps, "children" | "type"> {
  /** 可见标签。若不显示可见标签，需传入 `aria-label`，不要用 `placeholder` 代替标签。 */
  label?: ReactNode;
  /** 输入框下方的补充说明文字（如格式要求），读屏会在聚焦时一并读出。 */
  description?: ReactNode;
  /** 校验失败时显示的错误信息，可传入固定文案或根据校验结果动态返回。 */
  errorMessage?: string | ((validation: ValidationResult) => string);
  /** 占位文字，仅用于输入示例（如“name@company.cn”），不能替代标签或说明文字。 */
  placeholder?: string;
  /**
   * 输入内容类型，影响移动端软键盘类型与浏览器自动填充行为；密码输入请使用 PasswordField。
   * @default "text"
   */
  type?: "text" | "email" | "url" | "tel";
  /**
   * 控件尺寸。触屏设备上会自动适配最小触控高度与 16px 字号，避免 iOS 聚焦时放大页面。
   * @default "md"
   */
  size?: "sm" | "md" | "lg";
  /**
   * 窄屏（小于 640px）下的交互方式：`input` 直接展示输入框；`sheet` 展示为轻量摘要按钮，点击后弹出底部编辑面板（适合设置列表中的文本项）。
   * @default "input"
   */
  mobile?: TextFieldMobile;
  /** 输入框左侧的装饰性图标，对读屏隐藏。 */
  icon?: ReactNode;
  /** 输入框左侧的固定前缀文字（如“https://”“¥”），不计入输入值，读屏会作为补充说明读出；与 `icon` 二选一使用。 */
  prefix?: ReactNode;
  /** 输入框右侧的固定后缀文字（如“.yxqi.cn”“元”“%”），不计入输入值，读屏会作为补充说明读出。 */
  suffix?: ReactNode;
  /** 指向底层 `input` 元素的引用。 */
  ref?: Ref<HTMLInputElement>;
}

/**
 * 单行文本输入框，基于 React Aria TextField，自动完成标签、说明文字与错误提示的无障碍关联。
 *
 * @promote value, defaultValue, onChange, mobile, isRequired, isInvalid, isDisabled, isReadOnly, validate, name, autoComplete
 */
export function TextField({
  label,
  description,
  errorMessage,
  placeholder,
  type = "text",
  size = "md",
  mobile = "input",
  icon,
  prefix,
  suffix,
  ref,
  className,
  ...props
}: TextFieldProps) {
  const t = useStrings(textFieldStrings);
  const affix = useAffixes(prefix, suffix, props);
  const useSheet = useNarrowViewport(mobile === "sheet") && !props.isReadOnly;
  const inheritedLabel = useContext(ControlLabelContext);
  const inheritedDescription = useContext(ControlDescriptionContext);
  const fieldCtx = useContext(TextFieldContext);
  const ctxLabelledBy = fieldCtx && "aria-labelledby" in fieldCtx ? fieldCtx["aria-labelledby"] : undefined;
  const ctxDescribedBy = fieldCtx && "aria-describedby" in fieldCtx ? fieldCtx["aria-describedby"] : undefined;

  const isControlled = props.value !== undefined;
  const [uncontrolledValue, setUncontrolledValue] = useState(props.defaultValue ?? "");
  const currentValue = isControlled ? (props.value ?? "") : uncontrolledValue;
  const [sheetOpen, setSheetOpen] = useState(false);
  const [draft, setDraft] = useState(currentValue);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const sheetInputRef = useRef<HTMLInputElement>(null);
  const labelId = useId();
  const valueId = useId();

  useEffect(() => {
    if (!sheetOpen) return;
    const frame = requestAnimationFrame(() => sheetInputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [sheetOpen]);

  if (useSheet) {
    const sheetHeading = label ?? inheritedLabel;
    const sheetDescription = description ?? inheritedDescription;
    const displayText = currentValue.trim() ? currentValue : (placeholder ?? t.empty);
    const isEmpty = !currentValue.trim();
    const externalLabel = label ? labelId : (props["aria-labelledby"] ?? ctxLabelledBy);
    const triggerLabelledBy = externalLabel ? `${valueId} ${externalLabel}` : undefined;
    const triggerDescribedBy = props["aria-describedby"] ?? ctxDescribedBy;

    const openSheet = () => {
      if (props.isDisabled) return;
      setDraft(currentValue);
      setSheetError(null);
      setSheetOpen(true);
    };

    const commitSheet = () => {
      if (props.isRequired && !draft.trim()) {
        setSheetError(typeof errorMessage === "string" ? errorMessage : t.empty);
        return;
      }
      if (props.validate) {
        const res = props.validate(draft);
        const msg = Array.isArray(res) ? res[0] : res;
        if (msg) {
          setSheetError(typeof msg === "string" ? msg : typeof errorMessage === "string" ? errorMessage : t.empty);
          return;
        }
      }
      if (!isControlled) setUncontrolledValue(draft);
      props.onChange?.(draft);
      setSheetOpen(false);
    };

    return (
      <div
        className={typeof className === "string" ? `ui-text-field ${className}` : "ui-text-field"}
        data-size={size}
        data-mobile={mobile}
        data-mobile-sheet=""
        data-disabled={props.isDisabled || undefined}
        data-invalid={props.isInvalid || undefined}
      >
        {label ? (
          <span id={labelId} className="ui-label">
            {label}
          </span>
        ) : null}
        {props.name ? (
          // eslint-disable-next-line ui/no-raw-interactive -- 隐藏表单字段仅用于原生 FormData 提交
          <input type="hidden" name={props.name} value={currentValue} />
        ) : null}
        <AriaButton
          type="button"
          className="ui-text-field__sheet-trigger"
          isDisabled={props.isDisabled}
          aria-haspopup="dialog"
          aria-expanded={sheetOpen}
          aria-labelledby={triggerLabelledBy}
          aria-label={triggerLabelledBy ? undefined : (props["aria-label"] ?? t.editField)}
          aria-describedby={triggerDescribedBy}
          onPress={openSheet}
        >
          <span id={valueId} className="ui-text-field__sheet-value" data-placeholder={isEmpty || undefined}>
            {displayText}
          </span>
          <span className="ui-text-field__sheet-chevron" aria-hidden="true">
            <ChevronRightIcon />
          </span>
        </AriaButton>
        {description ? <span className="ui-description">{description}</span> : null}
        <ModalOverlay isOpen={sheetOpen} onOpenChange={setSheetOpen} isDismissable className="ui-text-field__sheet-overlay">
          <Modal className="ui-text-field__sheet">
            <AriaDialog
              className="ui-text-field__sheet-dialog"
              aria-label={sheetHeading ? undefined : (props["aria-label"] ?? t.editField)}
            >
              {({ close }) => (
                <>
                  <div className="ui-text-field__sheet-header">
                    {sheetHeading ? (
                      <Heading slot="title" className="ui-text-field__sheet-title">
                        {sheetHeading}
                      </Heading>
                    ) : null}
                    {sheetDescription ? <p className="ui-text-field__sheet-description">{sheetDescription}</p> : null}
                  </div>
                  <div className="ui-text-field__sheet-body">
                    {/* 清空外层 SettingsRow 注入的 TextFieldContext，避免弹层内输入框重复拼接标签 */}
                    <TextFieldContext.Provider value={null}>
                      <AriaTextField
                        aria-label={typeof sheetHeading === "string" ? sheetHeading : (props["aria-label"] ?? t.editField)}
                        type={type}
                        value={draft}
                        onChange={(next) => {
                          setDraft(next);
                          if (sheetError) setSheetError(null);
                        }}
                        isInvalid={Boolean(sheetError) || props.isInvalid}
                        isRequired={props.isRequired}
                        autoComplete={props.autoComplete}
                        inputMode={props.inputMode}
                        maxLength={props.maxLength}
                        className="ui-text-field"
                        data-size="md"
                      >
                        <div
                          className="ui-text-field__control"
                          data-has-icon={icon ? true : undefined}
                          data-has-affix={affix.has || undefined}
                        >
                          {icon ? (
                            <span className="ui-text-field__icon" aria-hidden="true">
                              {icon}
                            </span>
                          ) : null}
                          {affix.prefix}
                          <Input
                            ref={mergeRefs(sheetInputRef, ref ?? null)}
                            placeholder={placeholder}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && !isImeComposing(e)) {
                                e.preventDefault();
                                commitSheet();
                              }
                            }}
                          />
                          {affix.suffix}
                        </div>
                        {sheetError ? <span className="ui-field-error">{sheetError}</span> : null}
                      </AriaTextField>
                    </TextFieldContext.Provider>
                  </div>
                  <div className="ui-text-field__sheet-footer">
                    <Button variant="secondary" className="ui-text-field__sheet-cancel" onPress={close}>
                      {t.cancel}
                    </Button>
                    <Button variant="primary" className="ui-text-field__sheet-confirm" onPress={commitSheet}>
                      {t.confirm}
                    </Button>
                  </div>
                </>
              )}
            </AriaDialog>
          </Modal>
        </ModalOverlay>
      </div>
    );
  }

  return (
    <AriaTextField
      {...props}
      value={isControlled ? props.value : undefined}
      defaultValue={isControlled ? undefined : uncontrolledValue}
      onChange={(next) => {
        if (!isControlled) setUncontrolledValue(next);
        props.onChange?.(next);
      }}
      id={affix.id}
      aria-describedby={affix.describedBy}
      type={type}
      className={withUiClass("ui-text-field", className)}
      data-size={size}
      data-mobile={mobile}
    >
      {label ? <Label>{label}</Label> : null}
      <div
        className="ui-text-field__control"
        data-has-icon={icon ? true : undefined}
        data-has-affix={affix.has || undefined}
      >
        {icon ? (
          <span className="ui-text-field__icon" aria-hidden="true">
            {icon}
          </span>
        ) : null}
        {affix.prefix}
        <Input ref={ref} placeholder={placeholder} />
        {affix.suffix}
      </div>
      {description ? <Description>{description}</Description> : null}
      <FieldError>{errorMessage}</FieldError>
    </AriaTextField>
  );
}

export interface InputProps extends AriaInputProps {
  /** 指向底层 `input` 元素的引用。 */
  ref?: Ref<HTMLInputElement>;
}

/**
 * 统一样式的原生输入框，用于在自定义字段组件中组合标签与校验逻辑；常规场景直接使用 TextField 即可。
 */
export function Input({ className, ...props }: InputProps) {
  return <AriaInput {...props} className={withUiClass("ui-input", className)} />;
}

/**
 * 输入框的前后缀（TextField、NumberField 共用）：
 * - 有前后缀时，边框画在外层（.ui-text-field__control），输入框本身透明，前后缀和输入框排成一行；
 * - 前后缀通过 aria-describedby 关联给读屏（不进名称：名称是字段名，前后缀是格式说明）；
 * - 前后缀是指向输入框的 <label>，点它会聚焦输入框，不用 JS。输入框的名称由 aria-labelledby（字段标签）或 aria-label 决定，
 *   两者都优先于 <label>，所以名称不会变成“网站 https://”。
 */
export function useAffixes(prefix: ReactNode, suffix: ReactNode, props: { id?: string; "aria-describedby"?: string }) {
  const id = useId();
  const has = prefix != null || suffix != null;
  const inputId = props.id ?? `${id}-input`;
  const ids = [prefix != null ? `${id}-prefix` : null, suffix != null ? `${id}-suffix` : null, props["aria-describedby"]].filter(Boolean);
  const affix = (side: "start" | "end", content: ReactNode) =>
    content != null ? (
      <label id={`${id}-${side === "start" ? "prefix" : "suffix"}`} htmlFor={inputId} className="ui-text-field__affix" data-side={side}>
        {content}
      </label>
    ) : null;
  return {
    has,
    /** 只在有前后缀时指定输入框的 id（label 要指向它），否则交给 React Aria 生成 */
    id: has ? inputId : props.id,
    describedBy: ids.length ? ids.join(" ") : undefined,
    prefix: affix("start", prefix),
    suffix: affix("end", suffix),
  };
}
