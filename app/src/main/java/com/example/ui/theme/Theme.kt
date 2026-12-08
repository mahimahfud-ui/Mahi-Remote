package com.example.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val MahiDarkColorScheme = darkColorScheme(
    primary = CyanAccent,
    onPrimary = DarkCharcoalBg,
    primaryContainer = Color(0xFF173747),
    onPrimaryContainer = CyanAccent,
    secondary = MintAccent,
    onSecondary = DarkCharcoalBg,
    secondaryContainer = Color(0xFF153A34),
    onSecondaryContainer = MintAccent,
    tertiary = WarningAmber,
    onTertiary = DarkCharcoalBg,
    tertiaryContainer = Color(0xFF3B3021),
    onTertiaryContainer = WarningAmber,
    background = DarkCharcoalBg,
    onBackground = TextPrimary,
    surface = DarkSurface,
    onSurface = TextPrimary,
    surfaceVariant = DarkSurfaceElevated,
    onSurfaceVariant = TextSecondary,
    outline = DarkSurfaceBorder,
    outlineVariant = Color(0xFF1D2B3D),
    error = ErrorCoral,
    onError = DarkCharcoalBg,
    errorContainer = Color(0xFF47232D),
    onErrorContainer = ErrorCoral
)

@Composable
fun MahiRemoteTheme(
    content: @Composable () -> Unit
) {
    MaterialTheme(
        colorScheme = MahiDarkColorScheme,
        typography = Typography,
        content = content
    )
}

// Backward compatibility alias.
@Composable
fun MyApplicationTheme(
    darkTheme: Boolean = true,
    dynamicColor: Boolean = false,
    content: @Composable () -> Unit
) {
    MahiRemoteTheme(content = content)
}
