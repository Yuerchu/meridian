"use client";

import type { ReactNode, Ref } from "react";
import { useId } from "react";
import type { ButtonProps as AriaButtonProps, PressEvent } from "react-aria-components";
import {
  Button as AriaButton,
  CheckboxGroupContext,
  ComboBoxContext,
  NumberFieldContext,
  Provider,
  RadioGroupContext,
  SearchFieldContext,
  SelectContext,
  SliderContext,
  SwitchContext,
  TextFieldContext,
  ToggleButtonGroupContext,
} from "react-aria-components";
import { withUiClass } from "../../lib/class-name";
import { ControlDescriptionContext, ControlLabelContext, ControlVariantContext } from "../../lib/control-variant";
import { ChevronRightIcon } from "../../lib/icons";
import "./settings-list.css";

/**
 * 用于设置页面的分组列表组件，每行左侧展示配置项名称与说明，右侧可放置即时生效的交互控件，也可作为整行导航按钮进入局部详情。
 *
 * @packageDocumentation
 * @category 表单
 * @status 实验中
 */

/** 设置分组的容器外观：`card` 带独立外框卡片，`plain` 无外框与圆角，适合嵌在已有卡片、对话框或整页容器内。 */
export type SettingsGroupVariant = "card" | "plain";

export interface SettingsGroupProps {
  /**
   * 分组标题，例如“通知”。不写时整组直接是一张卡片，适用于周围已有标题的场景——
   * 子页面标题、抽屉标题；这时再写一组标题就是重复同一句话。
   */
  heading?: ReactNode;
  /** 显示在标题下方的分组说明。 */
  description?: ReactNode;
  /**
   * 分组容器外观：`card` 带独立表面底色与外框，`plain` 去掉外框只保留行分隔线，避免卡片套卡片。
   * @default "card"
   */
  variant?: SettingsGroupVariant;
  /**
   * 标题语义层级，根据页面结构层级调整。
   * @default 2
   */
  headingLevel?: 2 | 3 | 4;
  /** 组内包含的 SettingsRow 或 SettingsNavRow 条目。 */
  children: ReactNode;
  /** 根元素附加类名。 */
  className?: string;
  /** 指向根元素的引用。 */
  ref?: Ref<HTMLElement>;
}

/**
 * 渲染设置分组区域，各行之间显示分隔线。写了标题时是带名称的 section，不写时是没有名称的容器。
 *
 * @promote heading, description, variant, headingLevel
 */
export function SettingsGroup({
  heading,
  description,
  variant = "card",
  headingLevel = 2,
  children,
  className,
  ref,
}: SettingsGroupProps) {
  const headingId = useId();
  const Heading = `h${headingLevel}` as "h2";
  return (
    <section
      ref={ref}
      data-variant={variant}
      // 没有标题就没有可指的 id；指着一个不存在的 id 是无效标注，section 也不再有名称。
      {...(heading ? { "aria-labelledby": headingId } : null)}
      className={className ? `ui-settings-group ${className}` : "ui-settings-group"}
    >
      {heading || description ? (
        <div className="ui-settings-group__header">
          {heading ? (
            <Heading id={headingId} className="ui-settings-group__heading">
              {heading}
            </Heading>
          ) : null}
          {description ? <p className="ui-settings-group__description">{description}</p> : null}
        </div>
      ) : null}
      <div className="ui-settings-group__rows">{children}</div>
    </section>
  );
}

export type SettingsRowLayout = "inline" | "stacked";

export interface SettingsRowProps {
  /** 设置项名称（例如“邮件通知”），会作为行内受支持控件的无障碍名称，控件自身无需再传入 label。 */
  label: ReactNode;
  /** 设置项补充说明，说明更改该项产生的作用，聚焦控件时随名称一并播报。 */
  description?: ReactNode;
  /** 名称左侧的装饰图标，对读屏隐藏。 */
  icon?: ReactNode;
  /**
   * 行内排版方式：`inline` 将名称与说明放在左列、控件垂直居中在右列（窄屏下输入类与分段控件自动折到底部全宽）；`stacked` 将控件始终置底并占满全宽。
   * @default "inline"
   */
  layout?: SettingsRowLayout;
  /** 右侧交互控件，例如 Switch、Select、TextField 或 SegmentedControl。 */
  children: ReactNode;
  /** 根元素附加类名。 */
  className?: string;
  /** 指向根元素的引用。 */
  ref?: Ref<HTMLDivElement>;
}

/**
 * 渲染单行设置项并通过 React Aria Context 将名称和说明关联至右侧交互控件（不包括 Button 与单个 Checkbox）；`inline` 排版下支持的控件（如 `Select`）默认呈现为无外框行内形态。
 *
 * @promote label, description, icon, layout
 */
export function SettingsRow({ label, description, icon, layout = "inline", children, className, ref }: SettingsRowProps) {
  const labelId = useId();
  const descriptionId = useId();
  const a11y = { "aria-labelledby": labelId, "aria-describedby": description ? descriptionId : undefined };
  return (
    <div
      ref={ref}
      data-layout={layout}
      className={className ? `ui-settings-row ${className}` : "ui-settings-row"}
    >
      <div className="ui-settings-row__lead">
        {icon ? (
          <span className="ui-settings-row__icon" aria-hidden="true">
            {icon}
          </span>
        ) : null}
        <div className="ui-settings-row__text">
          <span id={labelId} className="ui-settings-row__label">
            {label}
          </span>
          {description ? (
            <span id={descriptionId} className="ui-settings-row__description">
              {description}
            </span>
          ) : null}
        </div>
      </div>
      <div className="ui-settings-row__control">
        <ControlLabelContext value={label}>
          <ControlDescriptionContext value={description}>
            <ControlVariantContext value={layout === "inline" ? "inline" : "outline"}>
              <Provider
                values={[
                  [SwitchContext, a11y],
                  [SelectContext, a11y],
                  [ComboBoxContext, a11y],
                  [TextFieldContext, a11y],
                  [NumberFieldContext, a11y],
                  [SearchFieldContext, a11y],
                  [SliderContext, a11y],
                  [RadioGroupContext, a11y],
                  [CheckboxGroupContext, a11y],
                  [ToggleButtonGroupContext, a11y],
                ]}
              >
                {children}
              </Provider>
            </ControlVariantContext>
          </ControlDescriptionContext>
        </ControlLabelContext>
      </div>
    </div>
  );
}

export interface SettingsNavRowProps {
  /** 目标页面或面板名称，同时作为按钮的无障碍名称。 */
  label: string;
  /** 显示在名称下方的补充说明，单独作为按钮的无障碍描述。 */
  description?: string;
  /** 名称左侧的装饰图标，对读屏隐藏。 */
  icon?: ReactNode;
  /** 显示在右侧箭头前的当前值或状态摘要（例如“400 dp”、“本机”），会一并加入按钮的无障碍描述。 */
  value?: ReactNode;
  /** 右侧尾标图标；默认显示向右箭头，传入 `null` 可隐藏箭头（适合“复制信息”等整行动作），也可传入自定义装饰图标。 */
  trailing?: ReactNode;
  /** 点击打开局部详情或触发整行动作的回调。配合 PageStack 使用时可将 event.target 传入 push，便于返回时恢复焦点。 */
  onPress: (event: PressEvent) => void;
  /** 是否禁用该导航行。 */
  isDisabled?: boolean;
  /** 标识该项是否为当前展示中的详情分支（渲染为按钮而非切换开关）。 */
  isCurrent?: boolean;
  /** 根按钮附加类名，支持 React Aria 状态函数写法。 */
  className?: AriaButtonProps["className"];
  /** 指向底层 button 元素的引用。 */
  ref?: Ref<HTMLButtonElement>;
}

/** 用于进入下一层设置、切换局部详情或触发整行动作的按钮行。名称与说明仅接受文本，行内不嵌套其他交互控件。 */
export function SettingsNavRow({
  label,
  description,
  icon,
  value,
  trailing,
  onPress,
  isDisabled,
  isCurrent,
  className,
  ref,
}: SettingsNavRowProps) {
  const hasValue = value !== undefined && value !== null && value !== "";
  const showDefaultChevron = trailing === undefined;
  return (
    <AriaButton
      ref={ref}
      type="button"
      className={withUiClass("ui-settings-row ui-settings-nav-row", className)}
      {...(isCurrent ? { "aria-current": "page" as const } : {})}
      isDisabled={isDisabled}
      onPress={onPress}
    >
      <span className="ui-settings-row__lead">
        {icon ? (
          <span className="ui-settings-row__icon" aria-hidden="true">
            {icon}
          </span>
        ) : null}
        <span className="ui-settings-row__text">
          <span className="ui-settings-row__label">{label}</span>
          {description ? <span className="ui-settings-row__description">{description}</span> : null}
        </span>
      </span>
      <span className="ui-settings-nav-row__end">
        {hasValue ? <span className="ui-settings-nav-row__value">{value}</span> : null}
        {showDefaultChevron ? (
          <ChevronRightIcon className="ui-settings-nav-row__chevron" />
        ) : trailing ? (
          <span className="ui-settings-nav-row__chevron" aria-hidden="true">
            {trailing}
          </span>
        ) : null}
      </span>
    </AriaButton>
  );
}
