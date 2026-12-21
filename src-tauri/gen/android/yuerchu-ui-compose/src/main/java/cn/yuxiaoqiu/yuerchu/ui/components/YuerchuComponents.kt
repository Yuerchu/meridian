package cn.yuxiaoqiu.yuerchu.ui.components

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import cn.yuxiaoqiu.yuerchu.ui.theme.YuerchuSpace
import cn.yuxiaoqiu.yuerchu.ui.theme.YuerchuTheme

enum class YuerchuButtonVariant { Primary, Secondary, Ghost, Destructive }
enum class YuerchuButtonSize { Sm, Md, Lg }
enum class YuerchuBadgeTone { Info, Accent, Success, Warning, Danger }

/**
 * `.ui-settings-group` (`settings-list.css`):
 * Heading & description sit OUTSIDE above a single `1px --border`, `--radius-panel`,
 * `--surface` rows container separated by `1px --border` hairlines.
 */
@Composable
fun YuerchuSettingsGroup(
    heading: String,
    modifier: Modifier = Modifier,
    description: String? = null,
    headerTrailing: (@Composable RowScope.() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val c = YuerchuTheme.colors
    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(YuerchuSpace.s3),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = YuerchuSpace.s1),
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(YuerchuSpace.s1),
            ) {
                Text(text = heading, style = YuerchuTheme.typography.headline, color = c.text)
                if (!description.isNullOrBlank()) {
                    Text(text = description, style = YuerchuTheme.typography.small, color = c.textSecondary)
                }
            }
            if (headerTrailing != null) {
                Spacer(Modifier.width(YuerchuSpace.s2))
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(YuerchuSpace.s1),
                    content = headerTrailing,
                )
            }
        }
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = YuerchuTheme.shapes.panel,
            color = c.surface,
            border = BorderStroke(1.dp, c.border),
            shadowElevation = 0.dp,
        ) {
            Column(modifier = Modifier.fillMaxWidth(), content = content)
        }
    }
}

/**
 * `.ui-settings-row` (`settings-list.css`): `padding: 12dp 16dp`.
 * Switches stay on the right; wide controls (like SegmentedControl) stack cleanly below.
 */
@Composable
fun YuerchuSettingsRow(
    title: String,
    modifier: Modifier = Modifier,
    description: String? = null,
    onClick: (() -> Unit)? = null,
    trailing: (@Composable RowScope.() -> Unit)? = null,
    below: (@Composable ColumnScope.() -> Unit)? = null,
) {
    val c = YuerchuTheme.colors
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val rowBg by animateColorAsState(
        targetValue = if (onClick != null && pressed) c.surfaceMuted else Color.Transparent,
        animationSpec = YuerchuTheme.motion.fastTween(),
        label = "rowBg",
    )
    Column(
        modifier = modifier
            .fillMaxWidth()
            .background(rowBg)
            .then(
                if (onClick != null) {
                    Modifier.clickable(interactionSource = interaction, indication = null, onClick = onClick)
                } else {
                    Modifier
                },
            )
            .padding(horizontal = YuerchuSpace.s4, vertical = YuerchuSpace.s3),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(YuerchuSpace.s1),
            ) {
                Text(text = title, style = YuerchuTheme.typography.body, color = c.text)
                if (!description.isNullOrBlank()) {
                    Text(text = description, style = YuerchuTheme.typography.small, color = c.textSecondary)
                }
            }
            if (trailing != null) {
                Spacer(Modifier.width(YuerchuSpace.s4))
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(YuerchuSpace.s2),
                    content = trailing,
                )
            }
        }
        if (below != null) {
            Spacer(Modifier.height(YuerchuSpace.s3))
            below()
        }
    }
}

/**
 * `.ui-tray` (`tray.css`, DESIGN.md §6.8):
 * Signature Yuerchu container — recessed `--surface-inset` shell (`--radius-surface = 28dp`,
 * `pad = 4dp`), exposed title strip at top with no background/divider, inner `--surface` panel
 * (`1px --border`, concentric `24dp` radius) hugging three sides, optional inset footer.
 */
@Composable
fun YuerchuTray(
    heading: String,
    modifier: Modifier = Modifier,
    description: String? = null,
    actions: (@Composable RowScope.() -> Unit)? = null,
    footer: (@Composable RowScope.() -> Unit)? = null,
    panelPadding: PaddingValues = PaddingValues(YuerchuSpace.s4),
    content: @Composable ColumnScope.() -> Unit,
) {
    val c = YuerchuTheme.colors
    val shapes = YuerchuTheme.shapes
    val pad = YuerchuSpace.s1
    Column(
        modifier = modifier
            .fillMaxWidth()
            .clip(shapes.surface)
            .background(c.surfaceInset)
            .padding(pad),
        verticalArrangement = Arrangement.spacedBy(pad),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .defaultMinSize(minHeight = 32.dp)
                .padding(horizontal = YuerchuSpace.s3, vertical = YuerchuSpace.s1),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Row(
                modifier = Modifier.weight(1f),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(YuerchuSpace.s2),
            ) {
                Text(text = heading, style = YuerchuTheme.typography.smallMedium, color = c.text)
                if (!description.isNullOrBlank()) {
                    Text(
                        text = description,
                        style = YuerchuTheme.typography.caption,
                        color = c.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (actions != null) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(YuerchuSpace.s1),
                    content = actions,
                )
            }
        }
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = shapes.concentric(shapes.surfaceRadius, pad),
            color = c.surface,
            border = BorderStroke(1.dp, c.border),
            shadowElevation = 0.dp,
        ) {
            Column(modifier = Modifier.padding(panelPadding), content = content)
        }
        if (footer != null) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = YuerchuSpace.s3, vertical = YuerchuSpace.s1),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
                content = footer,
            )
        }
    }
}

@Composable
fun YuerchuCard(
    modifier: Modifier = Modifier,
    contentPadding: PaddingValues = PaddingValues(YuerchuSpace.s4),
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = YuerchuTheme.colors
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = YuerchuTheme.shapes.panel,
        color = colors.surface,
        border = BorderStroke(1.dp, colors.border),
        shadowElevation = 0.dp,
    ) {
        Column(modifier = Modifier.padding(contentPadding), content = content)
    }
}

@Composable
fun YuerchuDivider(modifier: Modifier = Modifier) {
    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(1.dp)
            .background(YuerchuTheme.colors.border),
    )
}

/** `.ui-badge` (`badge.css`): `min-height: 22dp`, pill radius, optional 6dp tone dot. */
@Composable
fun YuerchuBadge(
    text: String,
    modifier: Modifier = Modifier,
    tone: YuerchuBadgeTone = YuerchuBadgeTone.Info,
    dot: Boolean = false,
) {
    val c = YuerchuTheme.colors
    val (bg, fg) = when (tone) {
        YuerchuBadgeTone.Info -> c.infoBg to c.infoFg
        YuerchuBadgeTone.Accent -> c.accentSubtle to c.accentStrong
        YuerchuBadgeTone.Success -> c.successBg to c.successFg
        YuerchuBadgeTone.Warning -> c.warningBg to c.warningFg
        YuerchuBadgeTone.Danger -> c.dangerBg to c.dangerFg
    }
    Row(
        modifier = modifier
            .defaultMinSize(minHeight = 22.dp)
            .clip(YuerchuTheme.shapes.pill)
            .background(bg)
            .padding(horizontal = YuerchuSpace.s2, vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(YuerchuSpace.s1),
    ) {
        if (dot) {
            Box(
                modifier = Modifier
                    .size(6.dp)
                    .clip(YuerchuTheme.shapes.pill)
                    .background(fg),
            )
        }
        Text(
            text = text,
            style = YuerchuTheme.typography.caption,
            color = fg,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/**
 * `.ui-button` (`button.css`):
 * - `Primary`: solid Ink, no border
 * - `Secondary`: `surface` + `1dp borderStrong` + subtle resting elevation
 * - `Ghost`: transparent + `textSecondary`, fills `surfaceMuted` on press
 * - `Destructive`: outlined `surface` + `1dp borderStrong` + `dangerFg` at rest (`dangerBg` on press)
 * - Disabled preserves shape with `surfaceMuted` + `textMuted` (never opacity wash)
 */
@Composable
fun YuerchuButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    variant: YuerchuButtonVariant = YuerchuButtonVariant.Primary,
    size: YuerchuButtonSize = YuerchuButtonSize.Md,
    enabled: Boolean = true,
) {
    val c = YuerchuTheme.colors
    val shapes = YuerchuTheme.shapes
    val motion = YuerchuTheme.motion
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed && enabled) motion.pressScale else 1f,
        animationSpec = if (pressed) tween(motion.durInstantMs) else motion.springSpec(),
        label = "btnScale",
    )
    val (height, hPad, shape, textStyle) = when (size) {
        YuerchuButtonSize.Sm -> Quad(36.dp, YuerchuSpace.s3, shapes.controlSm, YuerchuTheme.typography.smallMedium)
        YuerchuButtonSize.Md -> Quad(40.dp, YuerchuSpace.s4, shapes.control, YuerchuTheme.typography.bodyMedium)
        YuerchuButtonSize.Lg -> Quad(44.dp, YuerchuSpace.s5, shapes.controlLg, YuerchuTheme.typography.bodyMedium)
    }
    val (bg, fg, borderColor) = if (!enabled) {
        Triple(
            if (variant == YuerchuButtonVariant.Ghost) Color.Transparent else c.surfaceMuted,
            c.textMuted,
            Color.Transparent,
        )
    } else {
        when (variant) {
            YuerchuButtonVariant.Primary -> Triple(
                if (pressed) c.inkActive else c.ink,
                c.inkFg,
                Color.Transparent,
            )
            YuerchuButtonVariant.Secondary -> Triple(
                if (pressed) c.surfaceMuted else c.surface,
                c.text,
                c.borderStrong,
            )
            YuerchuButtonVariant.Ghost -> Triple(
                if (pressed) c.surfaceMuted else Color.Transparent,
                if (pressed) c.text else c.textSecondary,
                Color.Transparent,
            )
            YuerchuButtonVariant.Destructive -> Triple(
                if (pressed) c.dangerBg else c.surface,
                c.dangerFg,
                if (pressed) Color.Transparent else c.borderStrong,
            )
        }
    }
    Box(
        modifier = modifier
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .defaultMinSize(minHeight = height)
            .clip(shape)
            .background(bg)
            .then(
                if (borderColor != Color.Transparent) {
                    Modifier.border(1.dp, borderColor, shape)
                } else {
                    Modifier
                },
            )
            .clickable(
                enabled = enabled,
                interactionSource = interaction,
                indication = null,
                role = Role.Button,
                onClick = onClick,
            )
            .padding(horizontal = hPad),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = text,
            style = textStyle,
            color = fg,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

private data class Quad<A, B, C, D>(val a: A, val b: B, val c: C, val d: D)

/**
 * `.ui-switch` (`switch.css` coarse-pointer mobile sizing):
 * Track `44dp × 24dp`, smaller thumb (`16dp`) when OFF, fuller thumb (`20dp`) when ON,
 * and `+4dp` horizontal tactile stretch while pressed — critically damped spring (`bounce = 0`).
 */
@Composable
fun YuerchuSwitch(
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    accent: Boolean = false,
) {
    val c = YuerchuTheme.colors
    val motion = YuerchuTheme.motion
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()

    val trackW = 44.dp
    val trackH = 24.dp
    val thumbSize by animateDpAsState(
        targetValue = if (checked) 20.dp else 16.dp,
        animationSpec = motion.springSpec(),
        label = "swSize",
    )
    val thumbW by animateDpAsState(
        targetValue = (if (checked) 20.dp else 16.dp) + (if (pressed && enabled) 4.dp else 0.dp),
        animationSpec = motion.springSpec(),
        label = "swW",
    )
    val targetX = if (checked) {
        trackW - thumbW - 2.dp
    } else {
        4.dp
    }
    val thumbX by animateDpAsState(
        targetValue = targetX,
        animationSpec = motion.springSpec(),
        label = "swX",
    )
    val trackColor by animateColorAsState(
        targetValue = when {
            !enabled && checked -> c.textMuted
            !enabled -> c.surfaceMuted
            checked && accent -> c.accentSolid
            checked -> c.controlOn
            else -> c.controlTrack
        },
        animationSpec = motion.fastTween(),
        label = "swTrack",
    )
    val thumbColor by animateColorAsState(
        targetValue = when {
            !enabled && checked -> c.surface
            !enabled -> c.textMuted
            checked -> if (accent) c.accentFg else c.controlOnFg
            else -> c.controlOff
        },
        animationSpec = motion.fastTween(),
        label = "swThumb",
    )
    Box(
        modifier = modifier
            .size(width = trackW, height = trackH)
            .clip(YuerchuTheme.shapes.pill)
            .background(trackColor)
            .clickable(
                enabled = enabled,
                interactionSource = interaction,
                indication = null,
                role = Role.Switch,
                onClick = { onCheckedChange(!checked) },
            ),
        contentAlignment = Alignment.CenterStart,
    ) {
        Box(
            modifier = Modifier
                .offset(x = thumbX)
                .size(width = thumbW, height = thumbSize)
                .clip(YuerchuTheme.shapes.pill)
                .background(thumbColor),
        )
    }
}

/**
 * `.ui-segmented-control` (`segmented-control.css`):
 * Sliding raised `--surface` indicator with concentric inner radius (`14dp - 4dp = 10dp`)
 * gliding across a `--surface-muted` trough (`bounce = 0` spring).
 */
@Composable
fun <T> YuerchuSegmentedControl(
    options: List<Pair<T, String>>,
    selected: T,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (options.isEmpty()) return
    val c = YuerchuTheme.colors
    val shapes = YuerchuTheme.shapes
    val motion = YuerchuTheme.motion
    val pad = YuerchuSpace.s1
    val innerShape = shapes.concentric(shapes.controlRadius, pad)
    val selectedIndex = options.indexOfFirst { it.first == selected }.coerceAtLeast(0)

    BoxWithConstraints(
        modifier = modifier
            .fillMaxWidth()
            .height(40.dp)
            .clip(shapes.control)
            .background(c.surfaceMuted)
            .padding(pad),
    ) {
        val segWidth = maxWidth / options.size
        val indicatorX by animateDpAsState(
            targetValue = segWidth * selectedIndex,
            animationSpec = motion.springSpec(),
            label = "segSlide",
        )
        Box(
            modifier = Modifier
                .offset(x = indicatorX)
                .width(segWidth)
                .fillMaxHeight()
                .shadow(1.dp, innerShape, clip = false)
                .clip(innerShape)
                .background(c.surface),
        )
        Row(modifier = Modifier.fillMaxWidth().fillMaxHeight()) {
            for ((value, label) in options) {
                val active = value == selected
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight()
                        .clip(innerShape)
                        .clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                            role = Role.Tab,
                            onClick = { onSelect(value) },
                        ),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = label,
                        style = if (active) YuerchuTheme.typography.smallMedium else YuerchuTheme.typography.small,
                        color = if (active) c.text else c.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

/**
 * `.ui-tabbar` (`tabbar.css`):
 * `border-top: 1px solid --border`, `--surface` bg, icon above + label below (`min-height: 48dp`).
 * Active item uses `--text` + `--text-label` (500 weight), inactive uses `--text-secondary` +
 * `--text-caption` (400 weight) — no grey pill box and no decorative underline bar.
 */
@Composable
fun <T> YuerchuTabbar(
    items: List<T>,
    selected: T,
    onSelect: (T) -> Unit,
    label: (T) -> String,
    icon: @Composable (item: T, active: Boolean, tint: Color) -> Unit,
    modifier: Modifier = Modifier,
) {
    val c = YuerchuTheme.colors
    Column(
        modifier = modifier
            .fillMaxWidth()
            .background(c.surface)
            .navigationBarsPadding(),
    ) {
        YuerchuDivider()
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = YuerchuSpace.s2, vertical = YuerchuSpace.s1),
        ) {
            for (item in items) {
                val active = item == selected
                val fg by animateColorAsState(
                    targetValue = if (active) c.text else c.textSecondary,
                    animationSpec = YuerchuTheme.motion.fastTween(),
                    label = "tabFg",
                )
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .defaultMinSize(minHeight = 48.dp)
                        .clip(YuerchuTheme.shapes.item)
                        .clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                            role = Role.Tab,
                            onClick = { onSelect(item) },
                        ),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    icon(item, active, fg)
                    Spacer(Modifier.height(YuerchuSpace.s1))
                    Text(
                        text = label(item),
                        style = if (active) YuerchuTheme.typography.label else YuerchuTheme.typography.caption,
                        color = fg,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}
