package com.example.paperpiano.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.paperpiano.audio.SoundFontPreset
import com.example.paperpiano.camera.CameraLensOption
import com.example.paperpiano.logic.KeySpec
import com.example.paperpiano.network.PartnerLinkState
import com.example.paperpiano.vision.FingertipPoint
import com.example.paperpiano.vision.Point2f
import kotlin.math.hypot

/**
 * Modul E: Kompakte Benutzeroberfläche (Compose Material 3, Querformat-Vollbild)
 * - Obere Steuerleiste: Instrumenten-Dropdown + .sf2-Import, Kalibrieren/Sperren/Reset,
 *   Kamera-Linsen-Auswahl (0.5x / 1.0x / Makro), Mikro-Trigger, Sustain, Partner-PC, Empfindlichkeit.
 * - Butterweiche 4-Ecken-Kalibrierung (große Zielradien, ganzes Feld verschiebbar, Fadenkreuz).
 */
@Composable
fun PaperPianoHud(
    presets: List<SoundFontPreset>,
    selectedPresetIndex: Int,
    onSelectPreset: (Int) -> Unit,
    onImportSf2: () -> Unit,
    isLocked: Boolean,
    onToggleLock: () -> Unit,
    onResetCalibration: () -> Unit,
    availableLenses: List<CameraLensOption>,
    selectedLensId: String?,
    onSelectLens: (String) -> Unit,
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
    onUpdateCorners: (List<Point2f>) -> Unit,
    onFinishCornerDrag: () -> Unit,
    fingertips: List<FingertipPoint>,
    partnerLinkState: PartnerLinkState,
    partnerCode: String,
    onTogglePartnerLink: () -> Unit,
    cameraPreview: @Composable BoxScope.() -> Unit,
) {
    var presetMenuOpen by remember { mutableStateOf(false) }
    var lensMenuOpen by remember { mutableStateOf(false) }
    var activeDragIndex by remember { mutableIntStateOf(-1) }
    var draggingWholeBoard by remember { mutableStateOf(false) }

    // Keep latest state accessible inside pointerInput WITHOUT restarting pointerInput on every drag pixel!
    val latestCorners by rememberUpdatedState(quadCorners)
    val latestOnUpdateCorners by rememberUpdatedState(onUpdateCorners)
    val latestOnFinishDrag by rememberUpdatedState(onFinishCornerDrag)

    val activeLensLabel = remember(availableLenses, selectedLensId) {
        availableLenses.firstOrNull { it.id == selectedLensId }?.label
            ?: availableLenses.firstOrNull()?.label
            ?: "Kamera"
    }

    Box(modifier = Modifier.fillMaxSize().background(Color(0xFF090C12))) {
        cameraPreview()

        // 61-key perspective overlay + fingertip markers + smooth 4-corner & whole-board drag calibration
        Canvas(
            modifier = Modifier
                .fillMaxSize()
                .pointerInput(isLocked) {
                    if (isLocked) return@pointerInput
                    val hitRadiusPx = 56.dp.toPx()
                    val topBarHeightPx = 56.dp.toPx()
                    var draggedIndex = -1
                    var moveAll = false

                    detectDragGestures(
                        onDragStart = { offset ->
                            if (offset.y < topBarHeightPx) {
                                draggedIndex = -1
                                moveAll = false
                                return@detectDragGestures
                            }
                            val corners = latestCorners
                            if (corners.size != 4) return@detectDragGestures
                            val w = size.width.toFloat().coerceAtLeast(1f)
                            val h = size.height.toFloat().coerceAtLeast(1f)

                            // Pick the CLOSEST corner within generous 56dp hit radius
                            var bestIdx = -1
                            var bestDist = hitRadiusPx
                            corners.forEachIndexed { idx, c ->
                                val d = hypot(c.x * w - offset.x, c.y * h - offset.y)
                                if (d < bestDist) {
                                    bestDist = d
                                    bestIdx = idx
                                }
                            }

                            if (bestIdx in 0..3) {
                                draggedIndex = bestIdx
                                moveAll = false
                                activeDragIndex = bestIdx
                                draggingWholeBoard = false
                            } else if (isPointInsideQuad(offset.x / w, offset.y / h, corners)) {
                                // Dragging inside the keyboard translates all 4 corners smoothly together
                                draggedIndex = -1
                                moveAll = true
                                activeDragIndex = -1
                                draggingWholeBoard = true
                            } else {
                                draggedIndex = -1
                                moveAll = false
                            }
                        },
                        onDrag = { change, dragAmount ->
                            val corners = latestCorners
                            if (corners.size != 4) return@detectDragGestures
                            val w = size.width.toFloat().coerceAtLeast(1f)
                            val h = size.height.toFloat().coerceAtLeast(1f)

                            if (draggedIndex in 0..3) {
                                change.consume()
                                val current = corners[draggedIndex]
                                val nx = (current.x + dragAmount.x / w).coerceIn(0.01f, 0.99f)
                                val ny = (current.y + dragAmount.y / h).coerceIn(0.07f, 0.98f)
                                val updated = corners.toMutableList()
                                updated[draggedIndex] = Point2f(nx, ny)
                                latestOnUpdateCorners(updated)
                            } else if (moveAll) {
                                change.consume()
                                val dx = dragAmount.x / w
                                val dy = dragAmount.y / h
                                val minX = corners.minOf { it.x }
                                val maxX = corners.maxOf { it.x }
                                val minY = corners.minOf { it.y }
                                val maxY = corners.maxOf { it.y }
                                val clampedDx = dx.coerceIn(0.01f - minX, 0.99f - maxX)
                                val clampedDy = dy.coerceIn(0.07f - minY, 0.98f - maxY)
                                val updated = corners.map { Point2f(it.x + clampedDx, it.y + clampedDy) }
                                latestOnUpdateCorners(updated)
                            }
                        },
                        onDragEnd = {
                            if (draggedIndex in 0..3 || moveAll) {
                                latestOnFinishDrag()
                            }
                            draggedIndex = -1
                            moveAll = false
                            activeDragIndex = -1
                            draggingWholeBoard = false
                        },
                        onDragCancel = {
                            draggedIndex = -1
                            moveAll = false
                            activeDragIndex = -1
                            draggingWholeBoard = false
                        },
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
                    val fill = if (key.midi in activeMidiNotes) Color(0xAA38BDF8) else Color(0x2EFFFFFF)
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
                    val fill = if (key.midi in activeMidiNotes) Color(0xCCF59E0B) else Color(0xB5090C12)
                    drawPath(path, color = fill)
                }

                // Outer calibration border
                val borderPath = Path().apply {
                    moveTo(p0.x, p0.y)
                    lineTo(p1.x, p1.y)
                    lineTo(p2.x, p2.y)
                    lineTo(p3.x, p3.y)
                    close()
                }
                val frameColor = when {
                    isLocked -> Color(0xAA10B981)
                    draggingWholeBoard -> Color(0xFFF59E0B)
                    else -> Color(0xFF38BDF8)
                }
                drawPath(
                    path = borderPath,
                    color = frameColor,
                    style = Stroke(
                        width = if (isLocked) 2.5f else 3.5f,
                        pathEffect = if (isLocked) null else PathEffect.dashPathEffect(floatArrayOf(16f, 10f)),
                    ),
                )

                // 4 large, high-precision calibration corner handles with crosshairs
                val cornerOffsets = listOf(p0, p1, p2, p3)
                cornerOffsets.forEachIndexed { idx, corner ->
                    val isDraggingThis = activeDragIndex == idx
                    val radius = if (isLocked) 10f else if (isDraggingThis) 34f else 24f
                    val ringColor = when {
                        isLocked -> Color(0xFF10B981)
                        isDraggingThis -> Color(0xFFF59E0B)
                        else -> Color(0xFF38BDF8)
                    }
                    if (!isLocked) {
                        // Semi-transparent touch halo
                        drawCircle(color = ringColor.copy(alpha = if (isDraggingThis) 0.30f else 0.16f), radius = radius, center = corner)
                        // Exact corner crosshair so finger never hides alignment point
                        val cross = if (isDraggingThis) 44f else 18f
                        drawLine(ringColor, Offset(corner.x - cross, corner.y), Offset(corner.x + cross, corner.y), strokeWidth = 2.4f)
                        drawLine(ringColor, Offset(corner.x, corner.y - cross), Offset(corner.x, corner.y + cross), strokeWidth = 2.4f)
                    }
                    drawCircle(color = ringColor, radius = radius, center = corner, style = Stroke(width = if (isDraggingThis) 4.5f else 3f))
                    drawCircle(color = Color.White, radius = 4.5f, center = corner)
                }
            }

            // Fingertip markers (Landmarks 4, 8, 12, 16, 20) with live shadow-contact feedback
            fingertips.forEach { tip ->
                val center = Offset(tip.xNorm * size.width, tip.yNorm * size.height)
                val touchingShadow = tip.shadowContact >= 0.42f
                val markerColor = if (touchingShadow) Color(0xFFF59E0B) else Color(0xFF38BDF8)
                drawCircle(
                    color = markerColor.copy(alpha = if (touchingShadow) 0.35f else 0.18f),
                    radius = if (touchingShadow) 18f else 12f,
                    center = center,
                )
                drawCircle(color = markerColor, radius = if (touchingShadow) 11f else 8f, center = center)
                drawCircle(color = Color.White, radius = 4f, center = center)
            }
        }

        // Calibration helper hint banner at bottom when unlocked
        if (!isLocked) {
            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = 12.dp)
                    .background(Color(0xCC0D1322), shape = MaterialTheme.shapes.medium)
                    .padding(horizontal = 14.dp, vertical = 6.dp),
            ) {
                Text(
                    text = "Ecken ziehen zum Anpassen · Mitte ziehen zum Verschieben · danach „Sperren“ tippen",
                    color = Color(0xFFBAE6FD),
                    fontSize = 12.sp,
                )
            }
        }

        // Compact single-row scrollable top control HUD bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(52.dp)
                .background(Color(0xE80A0E17))
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            // Instrument preset selector
            Box {
                FilledTonalButton(
                    onClick = { presetMenuOpen = true },
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                ) {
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

            OutlinedButton(
                onClick = onImportSf2,
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
            ) {
                Text(".sf2", fontSize = 12.sp)
            }

            // Camera Lens Dropdown (0.5x Ultraweit, 1.0x Haupt, Makro, Tele)
            Box {
                FilterChip(
                    selected = true,
                    onClick = { lensMenuOpen = true },
                    label = { Text(activeLensLabel, fontSize = 12.sp, maxLines = 1) },
                )
                DropdownMenu(expanded = lensMenuOpen, onDismissRequest = { lensMenuOpen = false }) {
                    availableLenses.forEach { lens ->
                        DropdownMenuItem(
                            text = {
                                val prefix = if (lens.id == selectedLensId) "✓ " else ""
                                Text("$prefix${lens.label}", fontSize = 13.sp)
                            },
                            onClick = {
                                lensMenuOpen = false
                                onSelectLens(lens.id)
                            },
                        )
                    }
                }
            }

            FilterChip(selected = isLocked, onClick = onToggleLock, label = {
                Text(if (isLocked) "Gesperrt ✓" else "Sperren", fontSize = 12.sp)
            })

            if (!isLocked) {
                OutlinedButton(
                    onClick = onResetCalibration,
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                ) {
                    Text("Reset", fontSize = 12.sp)
                }
            }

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
                modifier = Modifier.width(84.dp),
            )

            Text(
                text = "$fps FPS · ${"%.1f".format(latencyMs)} ms · $activeNotesLabel",
                color = Color(0xFF94A3B8),
                fontSize = 12.sp,
                maxLines = 1,
            )
        }
    }
}

private fun isPointInsideQuad(x: Float, y: Float, quad: List<Point2f>): Boolean {
    if (quad.size != 4) return false
    var inside = false
    var j = 3
    for (i in 0..3) {
        val xi = quad[i].x
        val yi = quad[i].y
        val xj = quad[j].x
        val yj = quad[j].y
        val intersect = ((yi > y) != (yj > y)) &&
            (x < (xj - xi) * (y - yi) / ((yj - yi).takeIf { it != 0f } ?: 1e-6f) + xi)
        if (intersect) inside = !inside
        j = i
    }
    return inside
}
