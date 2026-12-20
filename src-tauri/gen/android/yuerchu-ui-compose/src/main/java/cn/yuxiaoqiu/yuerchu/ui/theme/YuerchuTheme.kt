package cn.yuxiaoqiu.yuerchu.ui.theme

import androidx.compose.foundation.IndicationNodeFactory
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.interaction.InteractionSource
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.ui.Modifier
import androidx.compose.ui.node.DelegatableNode

/**
 * Disables Material Design's sparkling ripple globally under [YuerchuTheme]:
 * Yuerchu components express touch feedback through crisp surface shifts and
 * critically damped press scaling instead of MD ripples.
 */
object YuerchuNoIndication : IndicationNodeFactory {
    override fun create(interactionSource: InteractionSource): DelegatableNode = object : Modifier.Node() {}
    override fun equals(other: Any?): Boolean = other === this
    override fun hashCode(): Int = 0
}

object YuerchuTheme {
    val colors: YuerchuColors
        @Composable @ReadOnlyComposable get() = LocalYuerchuColors.current

    val shapes: YuerchuShapes
        @Composable @ReadOnlyComposable get() = LocalYuerchuShapes.current

    val typography: YuerchuTypography
        @Composable @ReadOnlyComposable get() = LocalYuerchuTypography.current

    val motion: YuerchuMotion
        @Composable @ReadOnlyComposable get() = LocalYuerchuMotion.current
}

/**
 * Bridges Yuerchu semantic colors into Material 3's [ColorScheme] so standard
 * inputs, dialogs, and sheets stay visually consistent with Yuerchu components.
 */
fun YuerchuColors.toMaterialColorScheme(): ColorScheme = if (isDark) {
    darkColorScheme(
        primary = ink,
        onPrimary = inkFg,
        primaryContainer = surfaceMuted,
        onPrimaryContainer = text,
        secondary = accent,
        onSecondary = accentFg,
        secondaryContainer = accentSubtle,
        onSecondaryContainer = accentStrong,
        background = background,
        onBackground = text,
        surface = surface,
        onSurface = text,
        surfaceVariant = surfaceMuted,
        onSurfaceVariant = textSecondary,
        surfaceContainerLowest = background,
        surfaceContainerLow = surfaceSunken,
        surfaceContainer = surface,
        surfaceContainerHigh = surfaceMuted,
        surfaceContainerHighest = borderStrong,
        outline = borderControl,
        outlineVariant = border,
        error = danger,
        onError = inkFg,
        errorContainer = dangerBg,
        onErrorContainer = dangerFg,
    )
} else {
    lightColorScheme(
        primary = ink,
        onPrimary = inkFg,
        primaryContainer = surfaceMuted,
        onPrimaryContainer = text,
        secondary = accent,
        onSecondary = accentFg,
        secondaryContainer = accentSubtle,
        onSecondaryContainer = accentStrong,
        background = background,
        onBackground = text,
        surface = surface,
        onSurface = text,
        surfaceVariant = surfaceMuted,
        onSurfaceVariant = textSecondary,
        surfaceContainerLowest = background,
        surfaceContainerLow = surfaceSunken,
        surfaceContainer = surface,
        surfaceContainerHigh = surfaceMuted,
        surfaceContainerHighest = border,
        outline = borderControl,
        outlineVariant = border,
        error = danger,
        onError = inkFg,
        errorContainer = dangerBg,
        onErrorContainer = dangerFg,
    )
}

@Composable
fun YuerchuTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    reducedMotion: Boolean = false,
    content: @Composable () -> Unit,
) {
    val colors = if (darkTheme) YuerchuDarkColors else YuerchuLightColors
    val shapes = YuerchuShapes()
    val typography = YuerchuTypography()
    val motion = if (reducedMotion) YuerchuReducedMotion else YuerchuStandardMotion

    CompositionLocalProvider(
        LocalYuerchuColors provides colors,
        LocalYuerchuShapes provides shapes,
        LocalYuerchuTypography provides typography,
        LocalYuerchuMotion provides motion,
    ) {
        MaterialTheme(colorScheme = colors.toMaterialColorScheme()) {
            CompositionLocalProvider(
                LocalIndication provides YuerchuNoIndication,
                LocalContentColor provides colors.text,
                // Keep TextStyle.color = Color.Unspecified so Surface(contentColor = ...)
                // properly propagates contrasting ink on solid Ink buttons in dark/light mode.
                LocalTextStyle provides typography.body,
                content = content,
            )
        }
    }
}
