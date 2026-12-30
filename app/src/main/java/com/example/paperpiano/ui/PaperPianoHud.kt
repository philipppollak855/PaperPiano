package com.example.paperpiano.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.paperpiano.audio.SoundFontPreset
import com.example.paperpiano.logic.KeySpec
import com.example.paperpiano.network.PartnerLinkState
import com.example.paperpiano.vision.FingertipPoint
import com.example.paperpiano.vision.Point2f

/**
 * Modul E: Kompakte Benutzeroberfläche (Compose Material 3, Querformat-Vollbild)
 * - Schmale obere Steuerleiste: Instrumenten-Dropdown + .sf2-Import, Kalibrieren/Sperren,
 *   Mikro-Trigger, Sustain, Empfindlichkeitsregler, FPS, Audio-Latenz und aktive Noten.
 * - Vollbild-Canvas mit halbtransparentem 61-Tasten-Raster, Fingerspitzen-Markern und 4-Ecken-Drag.
 */
@Composable
fun PaperPianoHud(
    presets: List<SoundFontPreset>,
    selectedPresetIndex: Int,
    onSelectPreset: (Int) -> Unit,
    onImportSf2: () -> Unit,
    isLocked: Boolean,
    onToggleLock: () -> Unit,
    useUltraWide: Boolean,
    onToggleUltraWide: () -> Unit,
    micTriggerEnabled: Boolean,
    onToggleMicTrigger: () -> Unit,
    sustainEnabled: Boolean,
    onToggleSustain: () -> Unit,
    sensitivity: Float,
    onSensitivityChange: (Float) -> Unit,
    fps: Int,
    latencyMs: Float,
    activeNotesLabel: String,
    keys: List<KeySpec>,
    activeMidiNotes: Set<Int>,
    quadCorners: List<Point2f>,
    onDragCorner: (Int, Point2f) -> Unit,
    fingertips: List<FingertipPoint>,
    partnerLinkState: PartnerLinkState,
    partnerCode: String,
    onTogglePartnerLink: () -> Unit,
    cameraPreview: @Composable BoxScope.() -> Unit,
) {
    var presetMenuOpen by remember { mutableStateOf(false) }

    Box(modifier = Modifier.fillMaxSize().background(Color(0xFF090C12))) {
        cameraPreview()

        // 61-key perspective overlay + fingertip markers + 4-corner calibration handles
        Canvas(
            modifier = Modifier
                .fillMaxSize()
                .pointerInput(isLocked, quadCorners) {
                    if (isLocked) return@pointerInput
                    var draggedIndex = -1
                    detectDragGestures(
                        onDragStart = { offset ->
                            val w = size.width.toFloat().coerceAtLeast(1f)
                            val h = size.height.toFloat().coerceAtLeast(1f)
                            draggedIndex = quadCorners.indexOfFirst { corner ->
                                val dx = corner.x * w - offset.x
                                val dy = corner.y * h - offset.y
                                (dx * dx + dy * dy) < (48f * 48f)
                            }
                        },
                        onDrag = { change, _ ->
                            if (draggedIndex in 0..3) {
                                change.consume()
                                val nx = (change.position.x / size.width).coerceIn(0.02f, 0.98f)
                                val ny = (change.position.y / size.height).coerceIn(0.08f, 0.96f)
                                onDragCorner(draggedIndex, Point2f(nx, ny))
                            }
                        },
                        onDragEnd = { draggedIndex = -1 },
                    )
                }
        ) {
            if (quadCorners.size == 4) {
                val p0 = Offset(quadCorners[0].x * size.width, quadCorners[0].y * size.height)
                val p1 = Offset(quadCorners[1].x * size.width, quadCorners[1].y * size.height)
                val p2 = Offset(quadCorners[2].x * size.width, quadCorners[2].y * size.height)
                val p3 = Offset(quadCorners[3].x * size.width, quadCorners[3].y * size.height)

                fun bilinear(u: Float, v: Float): Offset {
                    val top = Offset(p0.x + (p1.x - p0.x) * u, p0.y + (p1.y - p0.y) * u)
                    val bot = Offset(p3.x + (p2.x - p3.x) * u, p3.y + (p2.y - p3.y) * u)
                    return Offset(top.x + (bot.x - top.x) * v, top.y + (bot.y - top.y) * v)
                }

                // White keys first, then black keys on top
                keys.filter { !it.isBlack }.forEach { key ->
                    val path = Path().apply {
                        moveTo(bilinear(key.u0, 0f).x, bilinear(key.u0, 0f).y)
                        lineTo(bilinear(key.u1, 0f).x, bilinear(key.u1, 0f).y)
                        lineTo(bilinear(key.u1, 1f).x, bilinear(key.u1, 1f).y)
                        lineTo(bilinear(key.u0, 1f).x, bilinear(key.u0, 1f).y)
                        close()
                    }
                    val fill = if (key.midi in activeMidiNotes) Color(0xAA06B6D4) else Color(0x33FFFFFF)
                    drawPath(path, color = fill)
                    drawPath(path, color = Color(0x66CBD5E1), style = Stroke(width = 1.2f))
                }

                keys.filter { it.isBlack }.forEach { key ->
                    val path = Path().apply {
                        moveTo(bilinear(key.u0, 0f).x, bilinear(key.u0, 0f).y)
                        lineTo(bilinear(key.u1, 0f).x, bilinear(key.u1, 0f).y)
                        lineTo(bilinear(key.u1, key.v1).x, bilinear(key.u1, key.v1).y)
                        lineTo(bilinear(key.u0, key.v1).x, bilinear(key.u0, key.v1).y)
                        close()
                    }
                    val fill = if (key.midi in activeMidiNotes) Color(0xCCF59E0B) else Color(0xBB090C12)
                    drawPath(path, color = fill)
                }

                // 4 calibration corner handles
                val handleColor = if (isLocked) Color(0xFF10B981) else Color(0xFF06B6D4)
                listOf(p0, p1, p2, p3).forEach { corner ->
                    drawCircle(color = handleColor, radius = 14f, center = corner, style = Stroke(width = 3f))
                }
            }

            // Fingertip markers (Landmarks 4, 8, 12, 16, 20)
            fingertips.forEach { tip ->
                val center = Offset(tip.xNorm * size.width, tip.yNorm * size.height)
                drawCircle(color = Color(0xFF06B6D4), radius = 10f, center = center)
                drawCircle(color = Color.White, radius = 4f, center = center)
            }
        }

        // Compact single-row top control HUD bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(52.dp)
                .background(Color(0xE60D111A))
                .padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box {
                FilledTonalButton(onClick = { presetMenuOpen = true }, contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp)) {
                    Text(
                        text = presets.getOrNull(selectedPresetIndex)?.name ?: "Konzertflügel",
                        fontSize = 12.sp,
                        maxLines = 1,
                    )
                }
                DropdownMenu(expanded = presetMenuOpen, onDismissRequest = { presetMenuOpen = false }) {
                    presets.forEachIndexed { idx, preset ->
                        DropdownMenuItem(
                            text = { Text(preset.name, fontSize = 13.sp) },
                            onClick = {
                                onSelectPreset(idx)
                                presetMenuOpen = false
                            },
                        )
                    }
                }
            }

            OutlinedButton(onClick = onImportSf2, contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp)) {
                Text(".sf2 import", fontSize = 12.sp)
            }

            FilterChip(selected = isLocked, onClick = onToggleLock, label = {
                Text(if (isLocked) "Gesperrt" else "Kalibrieren", fontSize = 12.sp)
            })

            FilterChip(selected = useUltraWide, onClick = onToggleUltraWide, label = {
                Text("0.5x", fontSize = 12.sp)
            })

            FilterChip(selected = micTriggerEnabled, onClick = onToggleMicTrigger, label = {
                Text("Mikro", fontSize = 12.sp)
            })

            FilterChip(selected = sustainEnabled, onClick = onToggleSustain, label = {
                Text("Sustain", fontSize = 12.sp)
            })

            FilterChip(
                selected = partnerLinkState != PartnerLinkState.IDLE,
                onClick = onTogglePartnerLink,
                label = {
                    val text = when (partnerLinkState) {
                        PartnerLinkState.IDLE -> "Partner-PC"
                        PartnerLinkState.CONNECTING -> "Code …"
                        PartnerLinkState.WAITING_PC -> "Code $partnerCode"
                        PartnerLinkState.PAIRED -> "PC ✓ $partnerCode"
                        PartnerLinkState.ERROR -> "PC Fehler"
                    }
                    Text(text, fontSize = 12.sp, maxLines = 1)
                },
            )

            Slider(
                value = sensitivity,
                onValueChange = onSensitivityChange,
                valueRange = 0.1f..1.0f,
                modifier = Modifier.width(88.dp),
            )

            Spacer(modifier = Modifier.weight(1f))

            Text(
                text = "$fps FPS · ${"%.1f".format(latencyMs)} ms · $activeNotesLabel",
                color = Color(0xFF94A3B8),
                fontSize = 12.sp,
                maxLines = 1,
            )
        }
    }
}
