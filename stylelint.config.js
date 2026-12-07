import { createAppStylelintConfig } from './scripts/yuerchu-lint/app.ts'

// Yuerchu UI 下游规范检查器预设（由 `pnpm ui:sync` 从 Yuerchu UI `packages/lint/src` 同步）。
// 当前全量开启为 error 的门禁：
// - ui/css-scrollbar-gutter（纵向滚动容器防横跳）
// - ui/css-hover-not-disabled / ui/css-no-hover-grow / ui/css-no-negative-tracking / ui/css-no-primitive-token
// - block-no-empty / declaration-block-no-duplicate-custom-properties / declaration-block-no-duplicate-properties
// 其余带存量迁移债务的规则暂设为 null 并标明基线命中数，待 boardui → Yuerchu UI 清理完成逐条打开。
export default createAppStylelintConfig({
  prefix: 'm',
  tokenFiles: ['src/components/yuerchu-ui/styles/tokens.css', 'src/styles/meridian.css', 'src/styles/fonts.css'],
  external: ['--native-inset-*', '--ime-bottom', '--shiki-*', '--ant-*'],
  ignoreFiles: ['src/index.css', 'src/styles/fonts.css', 'src/styles/meridian.css'],
  rules: {
    // 存量迁移债务（2026-12 基线命中数），清理清零后逐条移除覆盖以恢复 error
    'ui/css-class-naming': null, // 123
    'ui/css-spacing-token': null, // 122
    'ui/css-font-token': null, // 116
    'ui/css-state-data-attr': null, // 38
    'ui/css-no-border-none': null, // 33
    'ui/css-no-outline-none': null, // 30
    'ui/css-known-token': null, // 25
    'ui/css-no-reduced-motion-query': null, // 12
    'ui/css-focus-ring': null, // 9
    'ui/css-motion-token': null, // 9
    'ui/css-container-width': null, // 9
    'ui/css-scrollbar': null, // 7
    'ui/css-no-vh': null, // 5
    'ui/css-radius-token': null, // 4
    'ui/css-z-index-token': null, // 4
    'ui/css-no-important': null, // 3
    'ui/css-no-literal-color': null, // 1
  },
})
