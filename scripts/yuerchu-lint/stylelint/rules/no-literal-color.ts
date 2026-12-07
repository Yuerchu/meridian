import valueParser from "postcss-value-parser";
import { DESIGN } from "../../meta.ts";
import { defineCssRule, inForcedColors } from "../define-rule.ts";

const COLOR_FUNCTIONS = new Set(["rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch", "color"]);
// 遮罩只用颜色的透明度（黑 = 显示，透明 = 隐藏），写在里面的颜色不是配色
const MASK_PROPS = /^(-webkit-)?mask(-image)?$/;
const ALLOWED_WORDS = new Set(["transparent", "currentcolor", "inherit", "initial", "unset", "none"]);
// CSS 颜色关键字（不含 transparent / currentColor）
const NAMED = new Set(
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen".split(" "),
);

export default defineCssRule(
  {
    id: "ui/css-no-literal-color",
    description: "组件 CSS 里禁止字面色值。",
    message: "不要写字面色值（hex、rgb()、oklch()、颜色名）。用语义 token，例如 var(--surface)、var(--text-secondary)、var(--accent)。",
    design: `${DESIGN} §4.1`,
    since: "0.1.0",
  },
  (root, report) => {
    root.walkDecls((decl) => {
      if (decl.prop.startsWith("--") || inForcedColors(decl) || MASK_PROPS.test(decl.prop)) return;
      valueParser(decl.value).walk((node) => {
        if (node.type === "function" && node.value === "var") return false;
        if (node.type === "function" && COLOR_FUNCTIONS.has(node.value.toLowerCase())) {
          report(decl, `发现：${valueParser.stringify(node)}`, node.value);
          return false;
        }
        if (node.type === "word") {
          const word = node.value.toLowerCase();
          if (/^#[0-9a-f]{3,8}$/.test(word) || (NAMED.has(word) && !ALLOWED_WORDS.has(word))) report(decl, `发现：${node.value}`, node.value);
        }
        return undefined;
      });
    });
  },
);
