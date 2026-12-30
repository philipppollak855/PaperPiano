package com.example.paperpiano.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.example.paperpiano.audio.Sf2CatalogItem
import com.example.paperpiano.audio.Sf2Category
import com.example.paperpiano.audio.SoundFontCatalog
import com.example.paperpiano.audio.SoundFontPreset
import com.example.paperpiano.camera.CameraLensOption
import com.example.paperpiano.logic.KeySpec
import com.example.paperpiano.network.PartnerLinkState
import com.example.paperpiano.update.UpdateUiState
import com.example.paperpiano.vision.FingertipPoint
import com.example.paperpiano.vision.Point2f
import kotlin.math.hypot

/**
 * Modul E: Kompakte Benutzeroberfläche (Compose Material 3, Querformat-Vollbild)
 * - Kontinuierliche Auto-ArUco-Selbstkalibrierung mit Live-Anzeige ("Auto 4/4")
 * - Vollständige Bild+Erkennungs-Invertierung (Auto-Flip / 180° / Spiegel X / Spiegel Y)
 * - Exakte FILL_CENTER-Koordinatenprojektion (1:1 deckungsgleich mit transformiertem Kamerabild)
 * - Integrierter SF2-Instrumentenkatalog mit Kategorien, Direkt-Download & Links
 * - Automatischer In-App-Update-Button
 */
@Composable
fun PaperPianoHud(
    presets: List<SoundFontPreset>,
    selectedPresetIndex: Int,
    onSelectPreset: (Int) -> Unit,
    onImportSf2: () -> Unit,
    downloadingSf2Id: String?,
    downloadingSf2Progress: Int,
    onDownloadSf2Item: (Sf2CatalogItem) -> Unit,
    onOpenUrl: (String) -> Unit,
    isLocked: Boolean,
    onToggleLock: () -> Unit,
    autoArucoEnabled: Boolean,
    visibleMarkerIds: Set<Int>,
    onToggleAutoAruco: () -> Unit,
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
    cameraAspectRatio: Float,
    mirrorX: Boolean,
    mirrorY: Boolean,
    autoMirrorEnabled: Boolean,
    onCycleMirror: () -> Unit,
    updateState: UpdateUiState,
    onTriggerUpdate: () -> Unit,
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
    var sf2CatalogOpen by remember { mutableStateOf(false) }
    var selectedSf2Category by remember { mutableStateOf(Sf2Category.ALL) }
    var activeDragIndex by remember { mutableIntStateOf(-1) }
    var draggingWholeBoard by remember { mutableStateOf(false) }

    // Keep latest state accessible inside pointerInput WITHOUT restarting pointerInput on every drag pixel!
    val latestCorners by rememberUpdatedState(quadCorners)
    val latestCamAspect by rememberUpdatedState(cameraAspectRatio)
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
        // Note: Both PreviewView AND the analysis bitmap are already mirrored/rotated identically,
        // so camNormToViewPx / viewPxToCamNorm map 1:1 without any double inversion.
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
                            val camAspect = latestCamAspect

                            val viewPts = corners.map { camNormToViewPx(it.x, it.y, w, h, camAspect) }
                            var bestIdx = -1
                            var bestDist = hitRadiusPx
                            viewPts.forEachIndexed { idx, pt ->
                                val d = hypot(pt.x - offset.x, pt.y - offset.y)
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
                            } else {
                                val touchCam = viewPxToCamNorm(offset.x, offset.y, w, h, camAspect)
                                if (isPointInsideQuad(touchCam.x, touchCam.y, corners)) {
                                    draggedIndex = -1
                                    moveAll = true
                                    activeDragIndex = -1
                                    draggingWholeBoard = true
                                } else {
                                    draggedIndex = -1
                                    moveAll = false
                                }
                            }
                        },
                        onDrag = { change, dragAmount ->
                            val corners = latestCorners
                            if (corners.size != 4) return@detectDragGestures
                            val w = size.width.toFloat().coerceAtLeast(1f)
                            val h = size.height.toFloat().coerceAtLeast(1f)
                            val camAspect = latestCamAspect

                            if (draggedIndex in 0..3) {
                                change.consume()
                                val currentPx = camNormToViewPx(
                                    corners[draggedIndex].x,
                                    corners[draggedIndex].y,
                                    w,
                                    h,
                                    camAspect,
                                )
                                val nextCam = viewPxToCamNorm(
                                    currentPx.x + dragAmount.x,
                                    currentPx.y + dragAmount.y,
                                    w,
                                    h,
                                    camAspect,
                                )
                                val updated = corners.toMutableList()
                                updated[draggedIndex] = Point2f(
                                    nextCam.x.coerceIn(0.005f, 0.995f),
                                    nextCam.y.coerceIn(0.005f, 0.995f),
                                )
                                latestOnUpdateCorners(updated)
                            } else if (moveAll) {
                                change.consume()
                                val originCam = viewPxToCamNorm(0f, 0f, w, h, camAspect)
                                val shiftedCam = viewPxToCamNorm(dragAmount.x, dragAmount.y, w, h, camAspect)
                                val dx = shiftedCam.x - originCam.x
                                val dy = shiftedCam.y - originCam.y
                                val minX = corners.minOf { it.x }
                                val maxX = corners.maxOf { it.x }
                                val minY = corners.minOf { it.y }
                                val maxY = corners.maxOf { it.y }
                                val clampedDx = dx.coerceIn(0.005f - minX, 0.995f - maxX)
                                val clampedDy = dy.coerceIn(0.005f - minY, 0.995f - maxY)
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
            val w = size.width
            val h = size.height

            if (quadCorners.size == 4) {
                val p0 = camNormToViewPx(quadCorners[0].x, quadCorners[0].y, w, h, cameraAspectRatio)
                val p1 = camNormToViewPx(quadCorners[1].x, quadCorners[1].y, w, h, cameraAspectRatio)
                val p2 = camNormToViewPx(quadCorners[2].x, quadCorners[2].y, w, h, cameraAspectRatio)
                val p3 = camNormToViewPx(quadCorners[3].x, quadCorners[3].y, w, h, cameraAspectRatio)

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
                    val fill = if (key.midi in activeMidiNotes) Color(0xAA38BDF8) else Color(0x28FFFFFF)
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
                    val fill = if (key.midi in activeMidiNotes) Color(0xCCF59E0B) else Color(0xAE090C12)
                    drawPath(path, color = fill)
                }

                // Outer calibration border (green when Auto-ArUco locked onto markers or manually locked)
                val borderPath = Path().apply {
                    moveTo(p0.x, p0.y)
                    lineTo(p1.x, p1.y)
                    lineTo(p2.x, p2.y)
                    lineTo(p3.x, p3.y)
                    close()
                }
                val markerLockActive = autoArucoEnabled && visibleMarkerIds.size >= 3
                val frameColor = when {
                    isLocked || markerLockActive -> Color(0xCC10B981)
                    draggingWholeBoard -> Color(0xFFF59E0B)
                    else -> Color(0xFF38BDF8)
                }
                drawPath(
                    path = borderPath,
                    color = frameColor,
                    style = Stroke(
                        width = if (isLocked || markerLockActive) 2.5f else 3.2f,
                        pathEffect = if (isLocked || markerLockActive) null else PathEffect.dashPathEffect(floatArrayOf(16f, 10f)),
                    ),
                )

                // 4 corner calibration handles showing live per-marker ArUco lock status
                val cornerOffsets = listOf(p0, p1, p2, p3)
                cornerOffsets.forEachIndexed { idx, corner ->
                    val isDraggingThis = activeDragIndex == idx
                    val markerVisible = idx in visibleMarkerIds
                    val radius = if (isLocked) 9f else if (isDraggingThis) 32f else if (markerVisible) 16f else 22f
                    val ringColor = when {
                        isDraggingThis -> Color(0xFFF59E0B)
                        markerVisible || isLocked -> Color(0xFF10B981)
                        else -> Color(0xFF38BDF8)
                    }
                    if (!isLocked) {
                        drawCircle(color = ringColor.copy(alpha = if (isDraggingThis) 0.30f else 0.16f), radius = radius, center = corner)
                        val cross = if (isDraggingThis) 42f else 16f
                        drawLine(ringColor, Offset(corner.x - cross, corner.y), Offset(corner.x + cross, corner.y), strokeWidth = 2.2f)
                        drawLine(ringColor, Offset(corner.x, corner.y - cross), Offset(corner.x, corner.y + cross), strokeWidth = 2.2f)
                    }
                    drawCircle(color = ringColor, radius = radius, center = corner, style = Stroke(width = if (isDraggingThis) 4f else 2.8f))
                    drawCircle(color = Color.White, radius = 4f, center = corner)
                }
            }

            // Fingertip markers (Landmarks 4, 8, 12, 16, 20) projected accurately onto FILL_CENTER preview
            fingertips.forEach { tip ->
                val center = camNormToViewPx(tip.xNorm, tip.yNorm, w, h, cameraAspectRatio)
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

        // Subtle live status pill at bottom when searching for markers or calibrating manually
        if (!isLocked && !(autoArucoEnabled && visibleMarkerIds.size >= 3)) {
            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = 12.dp)
                    .background(Color(0xCC0D1322), shape = RoundedCornerShape(10.dp))
                    .padding(horizontal = 14.dp, vertical = 6.dp),
            ) {
                val hint = if (autoArucoEnabled) {
                    "Auto-Kalibrierung aktiv (${visibleMarkerIds.size}/4 Marker sichtbar) · Alle 4 Ecken im Bild halten oder Ecken manuell ziehen"
                } else {
                    "Manueller Modus · Ecken ziehen zum Anpassen · oder „Auto-ArUco“ aktivieren"
                }
                Text(
                    text = hint,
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

            // Categorized SF2 Catalog & Import Dialog trigger
            OutlinedButton(
                onClick = { sf2CatalogOpen = true },
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
            ) {
                Text(
                    text = if (downloadingSf2Id != null) "SF2 $downloadingSf2Progress%" else "SF2 Katalog",
                    fontSize = 12.sp,
                    maxLines = 1,
                )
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

            // Continuous ArUco Self-Calibration chip with live 0..4 marker count
            FilterChip(
                selected = autoArucoEnabled,
                onClick = onToggleAutoAruco,
                label = {
                    val text = if (autoArucoEnabled) {
                        "Auto ${visibleMarkerIds.size}/4"
                    } else {
                        "Auto-ArUco"
                    }
                    Text(text, fontSize = 12.sp, maxLines = 1)
                },
            )

            // Full-Pipeline Camera + Recognition Mirror / 180° Flip chip
            FilterChip(
                selected = autoMirrorEnabled || mirrorX || mirrorY,
                onClick = onCycleMirror,
                label = {
                    val label = when {
                        autoMirrorEnabled && mirrorX && mirrorY -> "Auto 180° ✓"
                        autoMirrorEnabled && mirrorX -> "Auto Spiegel ✓"
                        autoMirrorEnabled && mirrorY -> "Auto Flip Y ✓"
                        autoMirrorEnabled -> "Auto-Flip"
                        mirrorX && mirrorY -> "180°"
                        mirrorX -> "Spiegel X"
                        mirrorY -> "Spiegel Y"
                        else -> "Normal"
                    }
                    Text(label, fontSize = 12.sp, maxLines = 1)
                },
            )

            FilterChip(selected = isLocked, onClick = onToggleLock, label = {
                Text(if (isLocked) "Fixiert ✓" else "Fixieren", fontSize = 12.sp)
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

            // Automatic In-App Update button (highlights automatically when a newer GitHub Release APK exists)
            when (updateState) {
                is UpdateUiState.Available -> {
                    Button(
                        onClick = onTriggerUpdate,
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                    ) {
                        Text("Update v${updateState.update.versionName} ⬇", fontSize = 12.sp, maxLines = 1)
                    }
                }
                is UpdateUiState.Downloading -> {
                    FilledTonalButton(
                        onClick = {},
                        enabled = false,
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                    ) {
                        Text("Lade ${updateState.progress}%", fontSize = 12.sp, maxLines = 1)
                    }
                }
                is UpdateUiState.Checking -> {
                    OutlinedButton(
                        onClick = {},
                        enabled = false,
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                    ) {
                        Text("Prüfe…", fontSize = 12.sp, maxLines = 1)
                    }
                }
                is UpdateUiState.Error -> {
                    OutlinedButton(
                        onClick = onTriggerUpdate,
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                    ) {
                        Text("Update ?", fontSize = 12.sp, maxLines = 1)
                    }
                }
                is UpdateUiState.Idle -> {
                    OutlinedButton(
                        onClick = onTriggerUpdate,
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                    ) {
                        Text("Update", fontSize = 12.sp, maxLines = 1)
                    }
                }
            }

            Text(
                text = "$fps FPS · ${"%.1f".format(latencyMs)} ms · $activeNotesLabel",
                color = Color(0xFF94A3B8),
                fontSize = 12.sp,
                maxLines = 1,
            )
        }

        // Categorized SF2 Instrument Catalog Dialog
        if (sf2CatalogOpen) {
            Sf2CatalogDialog(
                selectedCategory = selectedSf2Category,
                onSelectCategory = { selectedSf2Category = it },
                downloadingSf2Id = downloadingSf2Id,
                downloadingSf2Progress = downloadingSf2Progress,
                onDownloadItem = onDownloadSf2Item,
                onOpenUrl = onOpenUrl,
                onImportLocalSf2 = {
                    sf2CatalogOpen = false
                    onImportSf2()
                },
                onDismiss = { sf2CatalogOpen = false },
            )
        }
    }
}

@Composable
private fun Sf2CatalogDialog(
    selectedCategory: Sf2Category,
    onSelectCategory: (Sf2Category) -> Unit,
    downloadingSf2Id: String?,
    downloadingSf2Progress: Int,
    onDownloadItem: (Sf2CatalogItem) -> Unit,
    onOpenUrl: (String) -> Unit,
    onImportLocalSf2: () -> Unit,
    onDismiss: () -> Unit,
) {
    val filteredItems = remember(selectedCategory) {
        if (selectedCategory == Sf2Category.ALL) {
            SoundFontCatalog.ITEMS
        } else {
            SoundFontCatalog.ITEMS.filter { it.category == selectedCategory }
        }
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth(0.92f)
                .fillMaxHeight(0.88f),
            shape = RoundedCornerShape(14.dp),
            color = Color(0xFF0E1420),
            tonalElevation = 6.dp,
        ) {
            Column(modifier = Modifier.fillMaxSize().padding(14.dp)) {
                // Header
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = "SF2 SoundFont-Katalog nach Instrument",
                            color = Color(0xFFF1F5F9),
                            fontSize = 15.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Text(
                            text = "Direkt laden oder Link im Browser öffnen & über „Eigene .sf2“ importieren",
                            color = Color(0xFF94A3B8),
                            fontSize = 11.sp,
                        )
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilledTonalButton(
                            onClick = onImportLocalSf2,
                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                        ) {
                            Text("Eigene .sf2", fontSize = 12.sp)
                        }
                        OutlinedButton(
                            onClick = onDismiss,
                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                        ) {
                            Text("Schließen", fontSize = 12.sp)
                        }
                    }
                }

                Spacer(modifier = Modifier.height(10.dp))

                // Instrument category filter chips
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Sf2Category.entries.forEach { cat ->
                        FilterChip(
                            selected = selectedCategory == cat,
                            onClick = { onSelectCategory(cat) },
                            label = { Text(cat.label, fontSize = 12.sp, maxLines = 1) },
                        )
                    }
                }

                Spacer(modifier = Modifier.height(8.dp))
                HorizontalDivider(color = Color(0xFF1E293B))

                // Catalog list
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    items(filteredItems, key = { it.id }) { item ->
                        val isDownloading = downloadingSf2Id == item.id
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(Color(0xFF131B2B), RoundedCornerShape(10.dp))
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Column(modifier = Modifier.weight(1f).padding(end = 10.dp)) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Text(
                                        text = item.category.label.uppercase(),
                                        color = Color(0xFF38BDF8),
                                        fontSize = 10.sp,
                                        fontWeight = FontWeight.Bold,
                                    )
                                    Text(
                                        text = item.name,
                                        color = Color(0xFFF8FAFC),
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                    Text(
                                        text = "${item.sizeLabel} · ${item.license}",
                                        color = Color(0xFF94A3B8),
                                        fontSize = 11.sp,
                                    )
                                }
                                Text(
                                    text = item.instruments,
                                    color = Color(0xFFCBD5E1),
                                    fontSize = 11.sp,
                                )
                            }

                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                OutlinedButton(
                                    onClick = { onOpenUrl(item.directSf2Url ?: item.sourceUrl) },
                                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                                ) {
                                    Text("Link", fontSize = 12.sp)
                                }
                                if (item.directSf2Url != null) {
                                    Button(
                                        onClick = { onDownloadItem(item) },
                                        enabled = downloadingSf2Id == null,
                                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                                    ) {
                                        Text(
                                            text = if (isDownloading) "$downloadingSf2Progress%" else "Laden",
                                            fontSize = 12.sp,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/** Maps normalized camera coordinates [0..1] (already mirrored/rotated identically to PreviewView) into FILL_CENTER screen pixels. */
private fun camNormToViewPx(
    camX: Float,
    camY: Float,
    viewW: Float,
    viewH: Float,
    camAspect: Float,
): Offset {
    val safeCam = camAspect.coerceIn(0.5f, 3.0f)
    val viewAspect = (viewW / viewH.coerceAtLeast(1f)).coerceIn(0.5f, 3.0f)
    return if (viewAspect >= safeCam) {
        val scaleY = viewAspect / safeCam
        val vy = ((camY - 0.5f) * scaleY + 0.5f) * viewH
        Offset(camX * viewW, vy)
    } else {
        val scaleX = safeCam / viewAspect
        val vx = ((camX - 0.5f) * scaleX + 0.5f) * viewW
        Offset(vx, camY * viewH)
    }
}

/** Inverse of [camNormToViewPx]: maps screen touch pixels back into normalized camera [0..1] space. */
private fun viewPxToCamNorm(
    px: Float,
    py: Float,
    viewW: Float,
    viewH: Float,
    camAspect: Float,
): Point2f {
    val safeCam = camAspect.coerceIn(0.5f, 3.0f)
    val viewAspect = (viewW / viewH.coerceAtLeast(1f)).coerceIn(0.5f, 3.0f)
    val vx = px / viewW.coerceAtLeast(1f)
    val vy = py / viewH.coerceAtLeast(1f)
    return if (viewAspect >= safeCam) {
        val scaleY = viewAspect / safeCam
        Point2f(vx, (vy - 0.5f) / scaleY + 0.5f)
    } else {
        val scaleX = safeCam / viewAspect
        Point2f((vx - 0.5f) / scaleX + 0.5f, vy)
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
