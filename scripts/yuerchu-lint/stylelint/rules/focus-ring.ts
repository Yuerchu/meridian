import { DESIGN } from "../../meta.ts";
import { defineCssRule, inForcedColors } from "../define-rule.ts";

export default defineCssRule(
  {
    id: "ui/css-focus-ring",
    description: "焦点环和输入框外发光用 token。",
    message:
      "焦点环写 outline: var(--focus-ring)，偏移写 var(--focus-ring-offset)（会被裁切时写 calc(-1 * var(--focus-ring-width))）；输入框聚焦的外发光写 box-shadow: var(--focus-glow)。不要手写颜色和宽度，改焦点样式时只改 tokens.css 一处。",
    design: `${DESIGN} §8`,
    since: "0.1.0",
  },
  (root, report) => {
    root.walkDecls((decl) => {
      if (inForcedColors(decl)) return;
      const prop = decl.prop.toLowerCase();
      if ((prop === "outline" || prop === "outline-color") && /var\(--accent/.test(decl.value)) report(decl, `发现：${decl.prop}: ${decl.value}`);
      if (prop === "box-shadow" && /var\(--accent-subtle\)/.test(decl.value)) report(decl, `发现：box-shadow: ${decl.value}`);
    });
  },
);
