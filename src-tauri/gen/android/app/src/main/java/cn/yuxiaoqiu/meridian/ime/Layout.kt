package cn.yuxiaoqiu.meridian.ime

/**
 * The keyboard's layers as data. A key says what it does and how wide it is;
 * what a grid key sends and how it is labelled comes from the engine's token
 * table (`GridToken`), looked up by name, so the layout places keys and the
 * engine defines them. LayoutTest checks every token is placed exactly once.
 */
enum class Layer { GRID, QWERTY, NUMBER }

sealed interface KeyAction {
  /** A grid key, by token name (`ai`, `ng`, `t3`). */
  data class Token(val name: String) : KeyAction
  /** A QWERTY letter; Shift makes it a capital. */
  data class Letter(val ch: Char) : KeyAction
  /** Text inserted exactly as given (number layer, menu items). */
  data class Text(val text: String) : KeyAction
  /** `,` or `.` sent as a key, so the engine gives it the mode's width. */
  data class Punct(val ch: Char) : KeyAction
  data object Backspace : KeyAction
  data object Space : KeyAction
  data object Enter : KeyAction
  data object Shift : KeyAction
  /**
   * 中/英, on both letter layers: Chinese on the chosen Chinese layout, or
   * English, which is always QWERTY. One tap either way, whichever layout
   * Chinese is typed on; its long press chooses that layout.
   */
  data object ToggleMode : KeyAction
  /** Chinese is typed on this layer from now on (GRID or QWERTY). */
  data class ChineseLayout(val layer: Layer) : KeyAction
  data class ToLayer(val layer: Layer) : KeyAction
  /** Opens a toolbar panel directly from a key (e.g. `符号` on the number pad). */
  data class ToPanel(val panel: Panel) : KeyAction
  /** Pinyin syllable separator `'` (e.g. `xi'an`), sent directly to the engine. */
  data object Separator : KeyAction
  /** Back to whichever letter layer the number layer was opened from. */
  data object BackToLetters : KeyAction
  /** Empty space, for the half-key inset of a staggered row. */
  data object Spacer : KeyAction
}

/**
 * A key: its action, an optional fixed label, its width in columns, its
 * long-press menu, and an optional corner hint (otherwise the hint says what
 * the long press chiefly offers).
 */
data class KeySpec(
  val action: KeyAction,
  val label: String? = null,
  val width: Float = 1f,
  val menu: List<KeyAction> = emptyList(),
  val hint: String? = null,
)

typealias Row = List<KeySpec>

private fun t(name: String, vararg menu: KeyAction) = KeySpec(KeyAction.Token(name), menu = menu.toList())

/** The medials show the pinyin vowel as primary label (i/u/ü) with the underlying y/w/v hint. */
private fun medial(name: String, vowel: String) =
  KeySpec(KeyAction.Token(name), label = vowel, hint = name)
private fun text(s: String) = KeySpec(KeyAction.Text(s), label = s)
private val backspace = KeySpec(KeyAction.Backspace)

/** Tone keys by the name the engine gives them. 平声 is Space, not a key. */
private const val T2 = "t2"
private const val T3 = "t3"
private const val T4 = "t4"
private const val T5 = "t5"

/**
 * 注拼: nine columns of pinyin-lettered keys with zhuyin's structure.
 * Backspace is two columns (Space is 平声). The first row's long press also
 * offers its column's digit, 1 to 9.
 */
val GRID_LETTER_ROWS: List<Row> = listOf(
  listOf("b", "d", T4, T3, "z", T5, T2, "ai", "ao").mapIndexed { i, name -> t(name, KeyAction.Text("${i + 1}")) },
  listOf(t("p"), t("t"), t("g"), t("j"), t("c"), medial("y", "i"), t("a"), t("ei"), t("ou")),
  listOf(t("m"), t("n"), t("k"), t("q"), t("s"), medial("w", "u"), t("o"), t("er"), t("ng")),
  listOf(t("f"), t("l"), t("h"), t("x"), t("r"), medial("v", "ü"), t("e"), backspace.copy(width = 2f)),
)

private fun letters(s: String, digits: String? = null) = s.mapIndexed { i, c ->
  KeySpec(KeyAction.Letter(c), menu = digits?.let { listOf(KeyAction.Text(it[i].toString())) } ?: emptyList())
}

/** Pinyin and English. Ten columns; the second row is inset by half a key. */
val QWERTY_LETTER_ROWS: List<Row> = listOf(
  letters("qwertyuiop", "1234567890"),
  listOf(KeySpec(KeyAction.Spacer, width = 0.5f)) + letters("asdfghjkl") +
    KeySpec(KeyAction.Spacer, width = 0.5f),
  listOf(KeySpec(KeyAction.Shift, width = 1.5f)) + letters("zxcvbnm") + backspace.copy(width = 1.5f),
)

/**
 * 4-row × 5-column number pad (same total height as 5-row 注拼 and 4-row QWERTY):
 * - Left column: 3-row scrolling numeric symbols (`￥`, `$`, `-`, ...) + Row 4 `ABC`.
 * - Middle 3 columns: `1 2 3 / 4 5 6 / 7 8 9 / 符号 0 .`.
 * - Right column: `⌫` (1 row), `空格` (1 row), `⏎` (2 rows).
 * Digits and punctuation use `KeyAction.Text` so Chinese mode never turns `.` into `。`.
 */
val NUMBER_SYMBOLS: List<KeySpec> = listOf(
  "￥", "$", "-", ",", ":", "/", "+", "*", "=", "%", "@", "#",
).map(::text)

val NUMBER_DIAL_ROWS: List<Row> = listOf(
  listOf("1", "2", "3").map(::text),
  listOf("4", "5", "6").map(::text),
  listOf("7", "8", "9").map(::text),
  listOf(KeySpec(KeyAction.ToPanel(Panel.SYMBOLS), label = "符号"), text("0"), text(".")),
)

val NUMBER_ABC = KeySpec(KeyAction.BackToLetters, label = "ABC")
val NUMBER_BACKSPACE = backspace
val NUMBER_SPACE = KeySpec(KeyAction.Space)
val NUMBER_ENTER = KeySpec(KeyAction.Enter)

/**
 * The comma and full stop keys' menus. The comma holds what goes inside a
 * sentence and what opens; the full stop what ends one and what closes, in
 * mirrored order so an opening mark and its closing one sit at the same
 * place in the two menus. The first item is always the key's own mark in
 * the other width, the commonest reason to long-press it (preceded by `'`
 * when composing Pinyin so `xi'an` is reachable).
 */
fun commaMenu(chinese: Boolean, composingPinyin: Boolean = false): List<KeyAction> {
  val base = (listOf(if (chinese) "," else "，") + COMMA_REST).map { KeyAction.Text(it) }
  return if (composingPinyin) listOf(KeyAction.Separator) + base else base
}

fun stopMenu(chinese: Boolean): List<KeyAction> =
  (listOf(if (chinese) "." else "。") + STOP_REST).map { KeyAction.Text(it) }

internal val COMMA_REST = listOf("、", "；", "：", "“", "‘", "《", "（", "【", "「", "<", "(", "[")
internal val STOP_REST = listOf("？", "！", "……", "”", "’", "》", "）", "】", "」", ">", ")", "]")

/** Where the opening marks start in both menus (after the width item and three others). */
internal const val BRACKETS_FROM = 4

/** What 中/英's long press offers: the two layouts Chinese can be typed on. */
val CHINESE_LAYOUTS: List<KeyAction> = listOf(KeyAction.ChineseLayout(Layer.GRID), KeyAction.ChineseLayout(Layer.QWERTY))

private val toggleMode = KeySpec(KeyAction.ToggleMode, menu = CHINESE_LAYOUTS)

/** The bottom row for letter layers (GRID and QWERTY). Number pad is self-contained in 4 rows. */
fun bottomRow(layer: Layer): Row {
  val layerKey = KeySpec(KeyAction.ToLayer(Layer.NUMBER), label = "123")
  val comma = KeySpec(KeyAction.Punct(','))
  val stop = KeySpec(KeyAction.Punct('.'))
  return when (layer) {
    Layer.QWERTY -> listOf(
      layerKey.copy(width = 1.5f),
      toggleMode,
      comma,
      KeySpec(KeyAction.Space, width = 4f),
      stop,
      KeySpec(KeyAction.Enter, width = 1.5f),
    )
    Layer.GRID -> listOf(
      layerKey,
      toggleMode,
      comma,
      KeySpec(KeyAction.Space, width = 3f, hint = "ˉ"),
      stop,
      KeySpec(KeyAction.Enter, width = 2f),
    )
    Layer.NUMBER -> emptyList()
  }
}

fun rows(layer: Layer): List<Row> = when (layer) {
  Layer.GRID -> GRID_LETTER_ROWS + listOf(bottomRow(Layer.GRID))
  Layer.QWERTY -> QWERTY_LETTER_ROWS + listOf(bottomRow(Layer.QWERTY))
  // Four rows of the same total height as 5-row 注拼 and 4-row QWERTY.
  Layer.NUMBER -> NUMBER_DIAL_ROWS
}

/** A grid key's long-press menu: the precise keys behind it first, then its own extras. */
fun gridMenu(spec: KeySpec, tokens: Map<String, GridToken>): List<KeyAction> {
  val name = (spec.action as? KeyAction.Token)?.name ?: return spec.menu
  val variants = tokens[name]?.variants.orEmpty().map { KeyAction.Token(it) }
  return variants + spec.menu
}

/** What Enter says in a field whose editor action is `action`. */
fun enterLabel(action: Int?): String = when (action) {
  android.view.inputmethod.EditorInfo.IME_ACTION_GO -> "前往"
  android.view.inputmethod.EditorInfo.IME_ACTION_SEARCH -> "搜索"
  android.view.inputmethod.EditorInfo.IME_ACTION_SEND -> "发送"
  android.view.inputmethod.EditorInfo.IME_ACTION_NEXT -> "下一项"
  android.view.inputmethod.EditorInfo.IME_ACTION_DONE -> "完成"
  android.view.inputmethod.EditorInfo.IME_ACTION_PREVIOUS -> "上一项"
  else -> "⏎"
}
