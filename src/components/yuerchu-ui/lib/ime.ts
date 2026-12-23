/*
 * 判断键盘事件是否处于输入法（IME）组合态，避免中文选词或上屏原字母时误触发 Enter、Esc、Tab 等快捷键。
 *
 * 在 macOS Safari 中，按 Enter 确认原字母上屏时浏览器会先派发 compositionend 再派发 keydown，
 * 此时 event.isComposing 已变为 false，但 keyCode 仍为 229，因此必须同时判断两者。
 */

/** 原生 KeyboardEvent、React 合成 KeyboardEvent 或 React Aria KeyboardEvent 的最小事件形状。 */
export interface ImeKeyboardEvent {
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
  };
}

/**
 * 当前键盘事件是否仍在输入法组字过程中。
 * 兼容原生 DOM 事件、React 合成事件与 React Aria 的 `useKeyboard` 事件。
 */
export function isImeComposing(event: ImeKeyboardEvent): boolean {
  const native = event.nativeEvent ?? event;
  return Boolean(native.isComposing) || native.keyCode === 229 || event.keyCode === 229;
}
