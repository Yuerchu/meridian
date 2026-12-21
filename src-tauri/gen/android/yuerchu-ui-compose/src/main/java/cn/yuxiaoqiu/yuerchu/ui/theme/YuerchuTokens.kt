package cn.yuxiaoqiu.yuerchu.ui.theme

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.Easing
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Exact Tailwind v4 / `@yuerchu/ui` base palette converted from OKLCH values
 * in `yuerchu-ui/packages/ui/src/styles/tokens.css`.
 */
object YuerchuPalette {
    val White = Color(0xFFFFFFFF)
    val Black = Color(0xFF000000)

    val Neutral50 = Color(0xFFFAFAFA)
    val Neutral100 = Color(0xFFF5F5F5)
    val Neutral200 = Color(0xFFE5E5E5)
    val Neutral300 = Color(0xFFD4D4D4)
    val Neutral400 = Color(0xFFA1A1A1)
    val Neutral500 = Color(0xFF737373)
    val Neutral550 = Color(0xFF696969)
    val Neutral600 = Color(0xFF525252)
    val Neutral700 = Color(0xFF404040)
    val Neutral800 = Color(0xFF262626)
    val Neutral900 = Color(0xFF171717)
    val Neutral925 = Color(0xFF0F0F0F) // oklch(17% 0 0) dark --surface-sunken
    val Neutral950 = Color(0xFF0A0A0A)

    val Blue300 = Color(0xFF8EC5FF)
    val Blue400 = Color(0xFF51A2FF)
    val Blue500 = Color(0xFF2B7FFF)
    val Blue600 = Color(0xFF155DFC)
    val Blue700 = Color(0xFF1447E6)

    val Green300 = Color(0xFF7BF1A8)
    val Green400 = Color(0xFF05DF72)
    val Green500 = Color(0xFF00C950)
    val Green800 = Color(0xFF016630)

    val Amber300 = Color(0xFFFFD230)
    val Amber400 = Color(0xFFFFB900)
    val Amber500 = Color(0xFFFE9A00)
    val Amber800 = Color(0xFF973C00)

    val Red300 = Color(0xFFFFA2A2)
    val Red400 = Color(0xFFFF6467)
    val Red500 = Color(0xFFFB2C36)
    val Red600 = Color(0xFFE7000B)
    val Red700 = Color(0xFFC10007)
}

/** Semantic color tokens (components reference only this layer; see DESIGN.md §4.2). */
@Immutable
data class YuerchuColors(
    val isDark: Boolean,
    val background: Color,
    val surface: Color,
    val surfaceMuted: Color,
    val surfaceSunken: Color,
    val surfaceInset: Color,
    val border: Color,
    val borderStrong: Color,
    val borderHover: Color,
    val borderControl: Color,
    val text: Color,
    val textSecondary: Color,
    val textMuted: Color,
    val ink: Color,
    val inkHover: Color,
    val inkActive: Color,
    val inkFg: Color,
    val accent: Color,
    val accentStrong: Color,
    val accentSubtle: Color,
    val accentFg: Color,
    val accentSolid: Color,
    val infoBg: Color,
    val infoFg: Color,
    val successBg: Color,
    val successFg: Color,
    val warningBg: Color,
    val warningFg: Color,
    val danger: Color,
    val dangerBg: Color,
    val dangerFg: Color,
    val controlTrack: Color,
    val controlOff: Color,
    val controlOn: Color,
    val controlOnFg: Color,
    val overlay: Color,
)

val YuerchuLightColors = YuerchuColors(
    isDark = false,
    background = YuerchuPalette.White,
    surface = YuerchuPalette.White,
    surfaceMuted = YuerchuPalette.Neutral100,
    surfaceSunken = YuerchuPalette.Neutral50,
    surfaceInset = YuerchuPalette.Black.copy(alpha = 0.04f),
    border = YuerchuPalette.Neutral200,
    borderStrong = YuerchuPalette.Neutral300,
    borderHover = YuerchuPalette.Neutral400,
    borderControl = YuerchuPalette.Neutral500,
    text = YuerchuPalette.Neutral950,
    textSecondary = YuerchuPalette.Neutral550,
    textMuted = YuerchuPalette.Neutral400,
    ink = YuerchuPalette.Neutral950,
    inkHover = YuerchuPalette.Neutral800,
    inkActive = YuerchuPalette.Neutral700,
    inkFg = YuerchuPalette.White,
    accent = YuerchuPalette.Blue500,
    accentStrong = YuerchuPalette.Blue700,
    accentSubtle = YuerchuPalette.Blue500.copy(alpha = 0.12f),
    accentFg = YuerchuPalette.White,
    accentSolid = YuerchuPalette.Blue600,
    infoBg = YuerchuPalette.Neutral100,
    infoFg = YuerchuPalette.Neutral600,
    successBg = YuerchuPalette.Green500.copy(alpha = 0.12f),
    successFg = YuerchuPalette.Green800,
    warningBg = YuerchuPalette.Amber500.copy(alpha = 0.12f),
    warningFg = YuerchuPalette.Amber800,
    danger = YuerchuPalette.Red600,
    dangerBg = YuerchuPalette.Red500.copy(alpha = 0.12f),
    dangerFg = YuerchuPalette.Red700,
    controlTrack = YuerchuPalette.Neutral200,
    controlOff = YuerchuPalette.Neutral500,
    controlOn = YuerchuPalette.Neutral950,
    controlOnFg = YuerchuPalette.White,
    overlay = YuerchuPalette.Black.copy(alpha = 0.32f),
)

val YuerchuDarkColors = YuerchuColors(
    isDark = true,
    background = YuerchuPalette.Neutral950,
    surface = YuerchuPalette.Neutral900,
    surfaceMuted = YuerchuPalette.Neutral800,
    surfaceSunken = YuerchuPalette.Neutral925,
    surfaceInset = YuerchuPalette.Black.copy(alpha = 0.30f),
    border = YuerchuPalette.Neutral800,
    borderStrong = YuerchuPalette.Neutral700,
    borderHover = YuerchuPalette.Neutral600,
    borderControl = YuerchuPalette.Neutral500,
    text = YuerchuPalette.Neutral50,
    textSecondary = YuerchuPalette.Neutral400,
    textMuted = YuerchuPalette.Neutral500,
    ink = YuerchuPalette.Neutral50,
    inkHover = YuerchuPalette.Neutral200,
    inkActive = YuerchuPalette.Neutral300,
    inkFg = YuerchuPalette.Neutral950,
    accent = YuerchuPalette.Blue400,
    accentStrong = YuerchuPalette.Blue300,
    accentSubtle = YuerchuPalette.Blue400.copy(alpha = 0.16f),
    accentFg = YuerchuPalette.Neutral950,
    accentSolid = YuerchuPalette.Blue400,
    infoBg = YuerchuPalette.Neutral800,
    infoFg = YuerchuPalette.Neutral300,
    successBg = YuerchuPalette.Green400.copy(alpha = 0.16f),
    successFg = YuerchuPalette.Green300,
    warningBg = YuerchuPalette.Amber400.copy(alpha = 0.16f),
    warningFg = YuerchuPalette.Amber300,
    danger = YuerchuPalette.Red400,
    dangerBg = YuerchuPalette.Red400.copy(alpha = 0.16f),
    dangerFg = YuerchuPalette.Red300,
    controlTrack = YuerchuPalette.Neutral700,
    controlOff = YuerchuPalette.Neutral400,
    controlOn = YuerchuPalette.Neutral50,
    controlOnFg = YuerchuPalette.Neutral950,
    overlay = YuerchuPalette.Black.copy(alpha = 0.60f),
)

/** Purpose-named radii (DESIGN.md §4.4). */
@Immutable
data class YuerchuShapes(
    val itemRadius: Dp = 10.dp,
    val controlRadius: Dp = 14.dp,
    val panelRadius: Dp = 20.dp,
    val surfaceRadius: Dp = 28.dp,
    val item: RoundedCornerShape = RoundedCornerShape(10.dp),
    val controlSm: RoundedCornerShape = RoundedCornerShape(12.dp),
    val control: RoundedCornerShape = RoundedCornerShape(14.dp),
    val controlLg: RoundedCornerShape = RoundedCornerShape(16.dp),
    val panel: RoundedCornerShape = RoundedCornerShape(20.dp),
    val surface: RoundedCornerShape = RoundedCornerShape(28.dp),
    val pill: RoundedCornerShape = RoundedCornerShape(999.dp),
) {
    /** Concentric inner corner radius = max(itemRadius, outer - pad). */
    fun concentric(outer: Dp, padding: Dp): RoundedCornerShape =
        RoundedCornerShape((outer - padding).coerceAtLeast(itemRadius))
}

/** 4dp base spacing scale (DESIGN.md §4.6). */
object YuerchuSpace {
    val s1: Dp = 4.dp
    val s2: Dp = 8.dp
    val s3: Dp = 12.dp
    val s4: Dp = 16.dp
    val s5: Dp = 20.dp
    val s6: Dp = 24.dp
    val s8: Dp = 32.dp
    val s10: Dp = 40.dp
    val s12: Dp = 48.dp
    val s16: Dp = 64.dp
}

/** Typography scale restricted to weights 400 / 500 / 600 (DESIGN.md §4.7). */
@Immutable
data class YuerchuTypography(
    val title1: TextStyle = TextStyle(fontSize = 28.sp, lineHeight = 36.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.3).sp),
    val title2: TextStyle = TextStyle(fontSize = 22.sp, lineHeight = 30.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.25).sp),
    val title3: TextStyle = TextStyle(fontSize = 18.sp, lineHeight = 26.sp, fontWeight = FontWeight.SemiBold),
    val headline: TextStyle = TextStyle(fontSize = 16.sp, lineHeight = 24.sp, fontWeight = FontWeight.Medium),
    val body: TextStyle = TextStyle(fontSize = 14.sp, lineHeight = 22.sp, fontWeight = FontWeight.Normal),
    val bodyLg: TextStyle = TextStyle(fontSize = 16.sp, lineHeight = 24.sp, fontWeight = FontWeight.Normal),
    val bodyMedium: TextStyle = TextStyle(fontSize = 14.sp, lineHeight = 22.sp, fontWeight = FontWeight.Medium),
    val small: TextStyle = TextStyle(fontSize = 13.sp, lineHeight = 20.sp, fontWeight = FontWeight.Normal),
    val smallMedium: TextStyle = TextStyle(fontSize = 13.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium),
    val caption: TextStyle = TextStyle(fontSize = 12.sp, lineHeight = 18.sp, fontWeight = FontWeight.Normal),
    val label: TextStyle = TextStyle(fontSize = 11.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium, letterSpacing = 0.66.sp),
) {
    fun tabular(style: TextStyle): TextStyle = style.copy(fontFeatureSettings = "tnum")
}

/**
 * Motion tokens matching `yuerchu-ui/packages/ui/src/styles/tokens.css` §5.2:
 * critically damped spring (bounce = 0, visualDuration ~0.35s) and restrained
 * cubic-bezier curves. Reduced mode swaps token values cleanly without branching.
 */
@Immutable
data class YuerchuMotion(
    val durInstantMs: Int,
    val durFastMs: Int,
    val durStandardMs: Int,
    val durConsideredMs: Int,
    val pressScale: Float,
    val easeStandard: Easing,
    val easeEnter: Easing,
    val easeExit: Easing,
    val springStiffness: Float,
) {
    fun <T> fastTween(): FiniteAnimationSpec<T> = tween(durFastMs, easing = easeStandard)
    fun <T> standardTween(): FiniteAnimationSpec<T> = tween(durStandardMs, easing = easeEnter)
    fun <T> exitTween(): FiniteAnimationSpec<T> = tween(durFastMs, easing = easeExit)
    fun <T> springSpec(): FiniteAnimationSpec<T> =
        if (durStandardMs == 0) tween(0) else spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = springStiffness)
}

private val EaseStandard = CubicBezierEasing(0.22f, 1f, 0.36f, 1f)
private val EaseEnter = CubicBezierEasing(0.16f, 1f, 0.3f, 1f)
private val EaseExit = CubicBezierEasing(0.7f, 0f, 0.84f, 0f)

val YuerchuStandardMotion = YuerchuMotion(
    durInstantMs = 120,
    durFastMs = 160,
    durStandardMs = 240,
    durConsideredMs = 480,
    pressScale = 0.97f,
    easeStandard = EaseStandard,
    easeEnter = EaseEnter,
    easeExit = EaseExit,
    springStiffness = 460f,
)

val YuerchuReducedMotion = YuerchuMotion(
    durInstantMs = 0,
    durFastMs = 80,
    durStandardMs = 0,
    durConsideredMs = 0,
    pressScale = 1f,
    easeStandard = EaseStandard,
    easeEnter = EaseEnter,
    easeExit = EaseExit,
    springStiffness = 1500f,
)

val LocalYuerchuColors = staticCompositionLocalOf { YuerchuLightColors }
val LocalYuerchuShapes = staticCompositionLocalOf { YuerchuShapes() }
val LocalYuerchuTypography = staticCompositionLocalOf { YuerchuTypography() }
val LocalYuerchuMotion = staticCompositionLocalOf { YuerchuStandardMotion }
