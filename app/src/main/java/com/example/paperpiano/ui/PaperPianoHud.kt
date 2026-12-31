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
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.example.paperpiano.audio.InstalledSoundFont
import com.example.paperpiano.audio.Sf2CatalogItem
import com.example.paperpiano.audio.Sf2Category
import com.example.paperpiano.audio.SoundFontCatalog
import com.example.paperpiano.audio.SoundFontPreset
import com.example.paperpiano.camera.CameraLensOption
import com.example.paperpiano.logic.KeySpec
import com.example.paperpiano.network.PartnerLinkState
import com.example.paperpiano.update.AvailableUpdate
import com.example.paperpiano.update.UpdateUiState
import com.example.paperpiano.vision.FingertipPoint
import com.example.paperpiano.vision.Point2f
import kotlin.math.hypot
import kotlin.math.roundToInt

/**
 * Modul E: Aufgeräumte, daumenfreundliche Querformat-Oberfläche (Compose Material 3)
 * - Schlanke obere Leiste ohne horizontales Scrollen (Instrument, SF2, Status, Fixieren, Sustain, Update, Menü)
 * - Übersichtliches 2-Spalten-Einstellungsmenü (Linse, 1-Tipp Ausrichtung/Spiegeln, Sensitivität, Mikro, Partner-PC)
 * - Dedizierter SF2-Manager (Meine SF2-Bänke inkl. Downloads-Backup + kategorisierter SF2-Katalog mit Links)
 * - Dediziertes Update-Fenster mit Fortschrittsbalken, Berechtigungs-Assistent & sauberem Fehler-Feedback
 */
@Composable
fun PaperPianoHud(
    presets: List<SoundFontPreset>,
    selectedPresetIndex: Int,
    onSelectPreset: (Int) -> Unit,
    installedSoundFonts: List<InstalledSoundFont>,
    activeSoundFontName: String,
    onSelectInstalledSf2: (InstalledSoundFont) -> Unit,
    onImportSf2: () -> Unit,
    downloadingSf2Id: String?,
    downloadingSf2Progress: Int,
    onDownloadSf2Item: (Sf2CatalogItem) -> Unit,
    onOpenUrl: (String) -> Unit,
    isLocked: Boolean,
    onToggleLock: () -> Unit,
    autoArucoEnabled: Boolean,
    visibleMarkerIds: Set<Int>,
    linesLocked: Boolean = false,
    cameraTiltDeg: Float = 90f,
    torchEnabled: Boolean = false,
    onToggleTorch: () -> Unit = {},
    paperCalibrated: Boolean = false,
    paperCalibCountdownSec: Int = 0,
    onStartPaperCalibration: () -> Unit = {},
    hasReferenceBoard: Boolean = false,
    onCaptureReferenceBoard: () -> Unit = {},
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
    keyboardSize: Int,
    onSelectKeyboardSize: (Int) -> Unit,
    keys: List<KeySpec>,
    activeMidiNotes: Set<Int>,
    guideLeftNotes: Set<Int> = emptySet(),
    guideRightNotes: Set<Int> = emptySet(),
    guideWaitingNotes: Set<Int> = emptySet(),
    quadCorners: List<Point2f>,
    cameraAspectRatio: Float,
    mirrorX: Boolean,
    mirrorY: Boolean,
    autoMirrorEnabled: Boolean,
    onSelectMirrorMode: (auto: Boolean, flipX: Boolean, flipY: Boolean) -> Unit,
    currentVersionName: String,
    currentVersionCode: Int,
    updateState: UpdateUiState,
    onCheckForUpdate: () -> Unit,
    onStartUpdateDownload: (AvailableUpdate) -> Unit,
    onOpenInstallPermission: () -> Unit,
    onInstallDownloadedApk: () -> Unit,
    onUpdateCorners: (List<Point2f>) -> Unit,
    onFinishCornerDrag: () -> Unit,
    fingertips: List<FingertipPoint>,
    partnerLinkState: PartnerLinkState,
    partnerCode: String,
    onTogglePartnerLink: () -> Unit,
    cameraPreview: @Composable BoxScope.() -> Unit,
) {
    var presetMenuOpen by remember { mutableStateOf(false) }
    var keyboardMenuOpen by remember { mutableStateOf(false) }
    var settingsOpen by remember { mutableStateOf(false) }
    var sf2DialogOpen by remember { mutableStateOf(false) }
    var updateDialogOpen by remember { mutableStateOf(false) }
    var activeDragIndex by remember { mutableIntStateOf(-1) }
    var draggingWholeBoard by remember { mutableStateOf(false) }

    val latestCorners by rememberUpdatedState(quadCorners)
    val latestCamAspect by rememberUpdatedState(cameraAspectRatio)
    val latestOnUpdateCorners by rememberUpdatedState(onUpdateCorners)
    val latestOnFinishDrag by rememberUpdatedState(onFinishCornerDrag)

    val hasActionableUpdate = updateState is UpdateUiState.Available ||
        updateState is UpdateUiState.Downloading ||
        updateState is UpdateUiState.NeedsInstallPermission ||
        updateState is UpdateUiState.ReadyToInstall

    Box(modifier = Modifier.fillMaxSize().background(Color(0xFF090C12))) {
        cameraPreview()

        // Perspective keyboard overlay and draggable calibration
        Canvas(
            modifier = Modifier
                .fillMaxSize()
                .pointerInput(isLocked) {
                    if (isLocked) return@pointerInput
                    val hitRadiusPx = 56.dp.toPx()
                    val topBarHeightPx = 58.dp.toPx()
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

                // Exact 3x3 projective homography matching ArucoHomography (no bilinear tilt distortion!)
                val proj = computeUnitSquareProjective(p0, p1, p2, p3)
                fun projectKey(u: Float, v: Float): Offset = proj(u, v)

                keys.filter { !it.isBlack }.forEach { key ->
                    val k0 = projectKey(key.u0, 0f)
                    val k1 = projectKey(key.u1, 0f)
                    val k2 = projectKey(key.u1, 1f)
                    val k3 = projectKey(key.u0, 1f)
                    val path = Path().apply {
                        moveTo(k0.x, k0.y)
                        lineTo(k1.x, k1.y)
                        lineTo(k2.x, k2.y)
                        lineTo(k3.x, k3.y)
                        close()
                    }
                    val fill = when {
                        key.midi in activeMidiNotes -> Color(0xBB38BDF8)
                        key.midi in guideWaitingNotes -> Color(0xC810B981)
                        key.midi in guideRightNotes -> Color(0x7838BDF8)
                        key.midi in guideLeftNotes -> Color(0x786366F1)
                        else -> Color(0x28FFFFFF)
                    }
                    val strokeColor = if (key.midi in guideWaitingNotes) Color(0xFFA7F3D0) else Color(0x66CBD5E1)
                    val strokeWidth = if (key.midi in guideWaitingNotes) 2.6f else 1.2f
                    drawPath(path, color = fill)
                    drawPath(path, color = strokeColor, style = Stroke(width = strokeWidth))
                }

                keys.filter { it.isBlack }.forEach { key ->
                    val k0 = projectKey(key.u0, 0f)
                    val k1 = projectKey(key.u1, 0f)
                    val k2 = projectKey(key.u1, key.v1)
                    val k3 = projectKey(key.u0, key.v1)
                    val path = Path().apply {
                        moveTo(k0.x, k0.y)
                        lineTo(k1.x, k1.y)
                        lineTo(k2.x, k2.y)
                        lineTo(k3.x, k3.y)
                        close()
                    }
                    val fill = when {
                        key.midi in activeMidiNotes -> Color(0xCCF59E0B)
                        key.midi in guideWaitingNotes -> Color(0xDD10B981)
                        key.midi in guideRightNotes -> Color(0xB80EA5E9)
                        key.midi in guideLeftNotes -> Color(0xB84F46E5)
                        else -> Color(0xAE090C12)
                    }
                    drawPath(path, color = fill)
                    if (key.midi in guideWaitingNotes) {
                        drawPath(path, color = Color(0xFFA7F3D0), style = Stroke(width = 2.2f))
                    }
                }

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

                val cornerOffsets = listOf(p0, p1, p2, p3)
                cornerOffsets.forEachIndexed { idx, corner ->
                    val isDraggingThis = activeDragIndex == idx
                    val markerVisible = idx in visibleMarkerIds
                    val radius = if (isLocked) 8f else if (isDraggingThis) 32f else if (markerVisible) 15f else 22f
                    val ringColor = when {
                        isDraggingThis -> Color(0xFFF59E0B)
                        markerVisible || isLocked -> Color(0xFF10B981)
                        else -> Color(0xFF38BDF8)
                    }
                    if (!isLocked) {
                        drawCircle(color = ringColor.copy(alpha = if (isDraggingThis) 0.30f else 0.16f), radius = radius, center = corner)
                        val cross = if (isDraggingThis) 42f else 15f
                        drawLine(ringColor, Offset(corner.x - cross, corner.y), Offset(corner.x + cross, corner.y), strokeWidth = 2.2f)
                        drawLine(ringColor, Offset(corner.x, corner.y - cross), Offset(corner.x, corner.y + cross), strokeWidth = 2.2f)
                    }
                    drawCircle(color = ringColor, radius = radius, center = corner, style = Stroke(width = if (isDraggingThis) 4f else 2.8f))
                    drawCircle(color = Color.White, radius = 4f, center = corner)
                }
            }

            fingertips.forEach { tip ->
                val center = camNormToViewPx(tip.xNorm, tip.yNorm, w, h, cameraAspectRatio)
                val score = tip.pressScore.coerceIn(0f, 1.35f)
                val sweepDeg = (score.coerceAtMost(1f) * 360f)
                val ringColor = when {
                    tip.isPressed -> Color(0xFF10B981)
                    score >= 0.72f -> Color(0xFFF59E0B)
                    else -> Color(0xFF38BDF8)
                }
                val outerRadius = if (tip.isPressed) 20f else 15f
                drawCircle(
                    color = ringColor.copy(alpha = if (tip.isPressed) 0.34f else 0.14f),
                    radius = outerRadius,
                    center = center,
                )
                // Background track ring
                drawCircle(
                    color = Color(0x55E2E8F0),
                    radius = outerRadius,
                    center = center,
                    style = Stroke(width = 2.6f),
                )
                // Live press-score arc meter (0%..100%)
                if (sweepDeg > 3f) {
                    drawArc(
                        color = ringColor,
                        startAngle = -90f,
                        sweepAngle = sweepDeg,
                        useCenter = false,
                        topLeft = Offset(center.x - outerRadius, center.y - outerRadius),
                        size = Size(outerRadius * 2f, outerRadius * 2f),
                        style = Stroke(
                            width = if (tip.isPressed) 4.5f else 3.4f,
                            cap = StrokeCap.Round,
                        ),
                    )
                }
                drawCircle(color = ringColor, radius = if (tip.isPressed) 7.5f else 5.5f, center = center)
                drawCircle(color = Color.White, radius = 3f, center = center)
            }
        }

        // Clean, uncluttered top bar — everything fits without awkward horizontal scrolling!
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(54.dp)
                .background(Color(0xEB0A0E17))
                .padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            // Left: Active Instrument & SF2 Library/Catalog
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Box {
                    FilledTonalButton(
                        onClick = { presetMenuOpen = true },
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                    ) {
                        Text(
                            text = presets.getOrNull(selectedPresetIndex)?.name ?: "Konzertflügel",
                            fontSize = 12.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.widthIn(max = 150.dp),
                        )
                    }
                    DropdownMenu(expanded = presetMenuOpen, onDismissRequest = { presetMenuOpen = false }) {
                        presets.forEachIndexed { idx, preset ->
                            DropdownMenuItem(
                                text = {
                                    val prefix = if (idx == selectedPresetIndex) "✓ " else ""
                                    Text("$prefix${preset.name}", fontSize = 13.sp)
                                },
                                onClick = {
                                    onSelectPreset(idx)
                                    presetMenuOpen = false
                                },
                            )
                        }
                    }
                }

                OutlinedButton(
                    onClick = { sf2DialogOpen = true },
                    contentPadding = PaddingValues(horizontal = 11.dp, vertical = 6.dp),
                ) {
                    Text(
                        text = if (downloadingSf2Id != null) "SF2 $downloadingSf2Progress%" else "SF2",
                        fontSize = 12.sp,
                        maxLines = 1,
                    )
                }
            }

            // Center: Live chord or Auto-ArUco status
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier
                    .background(Color(0xAA131B2C), RoundedCornerShape(8.dp))
                    .padding(horizontal = 10.dp, vertical = 5.dp),
            ) {
                val markerText = when {
                    isLocked -> "Fixiert"
                    autoArucoEnabled && linesLocked -> "Marker ${visibleMarkerIds.size}/4 + Linien"
                    autoArucoEnabled -> "Marker ${visibleMarkerIds.size}/4"
                    else -> "Manuell"
                }
                val markerColor = when {
                    isLocked || (autoArucoEnabled && visibleMarkerIds.size >= 3) -> Color(0xFF34D399)
                    else -> Color(0xFF38BDF8)
                }
                Text(text = markerText, color = markerColor, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                Text(text = "·", color = Color(0xFF475569), fontSize = 12.sp)
                Text(
                    text = if (activeNotesLabel != "—") activeNotesLabel else "$fps FPS",
                    color = if (activeNotesLabel != "—") Color(0xFFF8FAFC) else Color(0xFF94A3B8),
                    fontSize = 12.sp,
                    fontWeight = if (activeNotesLabel != "—") FontWeight.Bold else FontWeight.Normal,
                    maxLines = 1,
                )
            }

            // Right: Lock, Sustain, Update Notification (when available), Settings Menu
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Box {
                    OutlinedButton(
                        onClick = { keyboardMenuOpen = true },
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                    ) {
                        Text("$keyboardSize Tasten", fontSize = 12.sp, maxLines = 1)
                    }
                    DropdownMenu(expanded = keyboardMenuOpen, onDismissRequest = { keyboardMenuOpen = false }) {
                        for (size in listOf(61, 88)) {
                            DropdownMenuItem(
                                text = {
                                    val range = if (size == 88) "A0–C8" else "C2–C7"
                                    val prefix = if (size == keyboardSize) "✓ " else ""
                                    Text("$prefix$size Tasten ($range)")
                                },
                                onClick = {
                                    onSelectKeyboardSize(size)
                                    keyboardMenuOpen = false
                                },
                            )
                        }
                    }
                }
                FilterChip(
                    selected = isLocked,
                    onClick = onToggleLock,
                    label = { Text(if (isLocked) "Fixiert" else "Fixieren", fontSize = 12.sp, maxLines = 1) },
                )

                FilterChip(
                    selected = sustainEnabled,
                    onClick = onToggleSustain,
                    label = { Text("Sustain", fontSize = 12.sp, maxLines = 1) },
                )

                if (hasActionableUpdate) {
                    val label = when (updateState) {
                        is UpdateUiState.Downloading -> "${updateState.progress}%"
                        is UpdateUiState.NeedsInstallPermission -> "Erlauben"
                        is UpdateUiState.ReadyToInstall -> "Installieren"
                        is UpdateUiState.Available -> "Update ⬇"
                        else -> "Update"
                    }
                    Button(
                        onClick = { updateDialogOpen = true },
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF10B981), contentColor = Color(0xFF042F2E)),
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                    ) {
                        Text(label, fontSize = 12.sp, fontWeight = FontWeight.Bold, maxLines = 1)
                    }
                }

                FilledTonalButton(
                    onClick = { settingsOpen = true },
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                ) {
                    Text("Menü", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                }
            }
        }

        // Live 2-second paper surface calibration banner
        if (paperCalibCountdownSec > 0) {
            Box(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .padding(top = 64.dp)
                    .background(Color(0xE6042F2E), shape = RoundedCornerShape(12.dp))
                    .padding(horizontal = 18.dp, vertical = 10.dp),
            ) {
                Text(
                    text = "Alle Finger locker aufs Papier legen… ${paperCalibCountdownSec}s",
                    color = Color(0xFF6EE7B7),
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Bold,
                )
            }
        }

        // Subtle bottom calibration hint only when unlocked and <3 markers visible
        if (!isLocked && !(autoArucoEnabled && visibleMarkerIds.size >= 3)) {
            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = 12.dp)
                    .background(Color(0xCC0D1322), shape = RoundedCornerShape(10.dp))
                    .padding(horizontal = 14.dp, vertical = 6.dp),
            ) {
                val hint = if (autoArucoEnabled) {
                    "Marker-Suche (${visibleMarkerIds.size}/4) · Alle 4 Ecken zeigen oder Ecken manuell ziehen"
                } else {
                    "Manueller Modus · Ecken ziehen · oben „Fixieren“ zum Sperren"
                }
                Text(text = hint, color = Color(0xFFBAE6FD), fontSize = 12.sp)
            }
        }

        // 1. Clean 2-Column Landscape Settings & Control Center
        if (settingsOpen) {
            SettingsControlDialog(
                availableLenses = availableLenses,
                selectedLensId = selectedLensId,
                onSelectLens = onSelectLens,
                autoMirrorEnabled = autoMirrorEnabled,
                mirrorX = mirrorX,
                mirrorY = mirrorY,
                onSelectMirrorMode = onSelectMirrorMode,
                autoArucoEnabled = autoArucoEnabled,
                visibleMarkerCount = visibleMarkerIds.size,
                isLocked = isLocked,
                cameraTiltDeg = cameraTiltDeg,
                torchEnabled = torchEnabled,
                onToggleTorch = onToggleTorch,
                paperCalibrated = paperCalibrated,
                paperCalibCountdownSec = paperCalibCountdownSec,
                onStartPaperCalibration = {
                    settingsOpen = false
                    onStartPaperCalibration()
                },
                hasReferenceBoard = hasReferenceBoard,
                onCaptureReferenceBoard = onCaptureReferenceBoard,
                onToggleAutoAruco = onToggleAutoAruco,
                onToggleLock = onToggleLock,
                onResetCalibration = onResetCalibration,
                sensitivity = sensitivity,
                onSensitivityChange = onSensitivityChange,
                micTriggerEnabled = micTriggerEnabled,
                onToggleMicTrigger = onToggleMicTrigger,
                sustainEnabled = sustainEnabled,
                onToggleSustain = onToggleSustain,
                partnerLinkState = partnerLinkState,
                partnerCode = partnerCode,
                onTogglePartnerLink = onTogglePartnerLink,
                activeSoundFontName = activeSoundFontName,
                latencyMs = latencyMs,
                currentVersionName = currentVersionName,
                currentVersionCode = currentVersionCode,
                updateState = updateState,
                onOpenSf2Manager = {
                    settingsOpen = false
                    sf2DialogOpen = true
                },
                onOpenUpdateDialog = {
                    settingsOpen = false
                    updateDialogOpen = true
                    if (updateState is UpdateUiState.Idle || updateState is UpdateUiState.UpToDate || updateState is UpdateUiState.Error) {
                        onCheckForUpdate()
                    }
                },
                onDismiss = { settingsOpen = false },
            )
        }

        // 2. Categorized SF2 Manager (My Saved/Backed-Up Banks + Categorized Instrument Catalog)
        if (sf2DialogOpen) {
            Sf2ManagerDialog(
                installedSoundFonts = installedSoundFonts,
                activeSoundFontName = activeSoundFontName,
                onSelectInstalled = { bank ->
                    onSelectInstalledSf2(bank)
                    sf2DialogOpen = false
                },
                downloadingSf2Id = downloadingSf2Id,
                downloadingSf2Progress = downloadingSf2Progress,
                onDownloadItem = onDownloadSf2Item,
                onOpenUrl = onOpenUrl,
                onImportLocalSf2 = {
                    sf2DialogOpen = false
                    onImportSf2()
                },
                onDismiss = { sf2DialogOpen = false },
            )
        }

        // 3. Dedicated In-App Update Dialog
        if (updateDialogOpen) {
            AppUpdateDialog(
                currentVersionName = currentVersionName,
                currentVersionCode = currentVersionCode,
                updateState = updateState,
                onCheckAgain = onCheckForUpdate,
                onStartDownload = onStartUpdateDownload,
                onOpenPermission = onOpenInstallPermission,
                onLaunchInstall = onInstallDownloadedApk,
                onOpenBrowserFallback = onOpenUrl,
                onDismiss = { updateDialogOpen = false },
            )
        }
    }
}

@Composable
private fun SettingsControlDialog(
    availableLenses: List<CameraLensOption>,
    selectedLensId: String?,
    onSelectLens: (String) -> Unit,
    autoMirrorEnabled: Boolean,
    mirrorX: Boolean,
    mirrorY: Boolean,
    onSelectMirrorMode: (auto: Boolean, flipX: Boolean, flipY: Boolean) -> Unit,
    autoArucoEnabled: Boolean,
    visibleMarkerCount: Int,
    isLocked: Boolean,
    cameraTiltDeg: Float,
    torchEnabled: Boolean,
    onToggleTorch: () -> Unit,
    paperCalibrated: Boolean,
    paperCalibCountdownSec: Int,
    onStartPaperCalibration: () -> Unit,
    hasReferenceBoard: Boolean,
    onCaptureReferenceBoard: () -> Unit,
    onToggleAutoAruco: () -> Unit,
    onToggleLock: () -> Unit,
    onResetCalibration: () -> Unit,
    sensitivity: Float,
    onSensitivityChange: (Float) -> Unit,
    micTriggerEnabled: Boolean,
    onToggleMicTrigger: () -> Unit,
    sustainEnabled: Boolean,
    onToggleSustain: () -> Unit,
    partnerLinkState: PartnerLinkState,
    partnerCode: String,
    onTogglePartnerLink: () -> Unit,
    activeSoundFontName: String,
    latencyMs: Float,
    currentVersionName: String,
    currentVersionCode: Int,
    updateState: UpdateUiState,
    onOpenSf2Manager: () -> Unit,
    onOpenUpdateDialog: () -> Unit,
    onDismiss: () -> Unit,
) {
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth(0.92f)
                .fillMaxHeight(0.88f),
            shape = RoundedCornerShape(16.dp),
            color = Color(0xFF0E1420),
            tonalElevation = 8.dp,
        ) {
            Column(modifier = Modifier.fillMaxSize().padding(16.dp)) {
                // Header
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column {
                        Text(
                            text = "PaperPiano CV · Steuerung & Einstellungen",
                            color = Color(0xFFF8FAFC),
                            fontSize = 16.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(
                            text = "Audio-Latenz ${"%.1f".format(latencyMs)} ms · Aktive SF2: $activeSoundFontName",
                            color = Color(0xFF94A3B8),
                            fontSize = 11.sp,
                        )
                    }
                    Button(
                        onClick = onDismiss,
                        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
                    ) {
                        Text("Fertig", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                }

                Spacer(modifier = Modifier.height(10.dp))
                HorizontalDivider(color = Color(0xFF1E293B))
                Spacer(modifier = Modifier.height(10.dp))

                // Two-column landscape layout
                Row(
                    modifier = Modifier.fillMaxSize(),
                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    // LEFT COLUMN: Camera, Orientation, Calibration
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight()
                            .verticalScroll(rememberScrollState()),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        SettingsSectionCard(title = "Kamera-Linse") {
                            Row(
                                modifier = Modifier.horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                availableLenses.forEach { lens ->
                                    FilterChip(
                                        selected = lens.id == selectedLensId,
                                        onClick = { onSelectLens(lens.id) },
                                        label = { Text(lens.label, fontSize = 12.sp) },
                                    )
                                }
                            }
                        }

                        SettingsSectionCard(title = "Kamera & Erkennung spiegeln (kombinierbar)") {
                            Row(
                                modifier = Modifier.horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                FilterChip(
                                    selected = autoMirrorEnabled,
                                    onClick = { onSelectMirrorMode(!autoMirrorEnabled, mirrorX, mirrorY) },
                                    label = { Text(if (autoMirrorEnabled) "Auto ✓" else "Auto", fontSize = 12.sp) },
                                )
                                FilterChip(
                                    selected = mirrorX,
                                    onClick = { onSelectMirrorMode(false, !mirrorX, mirrorY) },
                                    label = { Text(if (mirrorX) "Spiegel X ✓" else "Spiegel X", fontSize = 12.sp) },
                                )
                                FilterChip(
                                    selected = mirrorY,
                                    onClick = { onSelectMirrorMode(false, mirrorX, !mirrorY) },
                                    label = { Text(if (mirrorY) "Spiegel Y ✓" else "Spiegel Y", fontSize = 12.sp) },
                                )
                                FilterChip(
                                    selected = mirrorX && mirrorY,
                                    onClick = {
                                        val bothOn = mirrorX && mirrorY
                                        onSelectMirrorMode(false, !bothOn, !bothOn)
                                    },
                                    label = { Text("180° (X+Y)", fontSize = 12.sp) },
                                )
                                OutlinedButton(
                                    onClick = { onSelectMirrorMode(false, false, false) },
                                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                                ) {
                                    Text("Normal", fontSize = 12.sp)
                                }
                            }
                        }

                        SettingsSectionCard(
                            title = "Kalibrierung & Winkel (${cameraTiltDeg.toInt()}° · ${if (cameraTiltDeg < 65f) "Flachwinkel" else "Draufsicht"})",
                        ) {
                            Row(
                                modifier = Modifier.horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                FilterChip(
                                    selected = autoArucoEnabled,
                                    onClick = onToggleAutoAruco,
                                    label = { Text("Auto-ArUco ($visibleMarkerCount/4)", fontSize = 12.sp) },
                                )
                                FilterChip(
                                    selected = isLocked,
                                    onClick = onToggleLock,
                                    label = { Text(if (isLocked) "Fixiert ✓" else "Fixieren", fontSize = 12.sp) },
                                )
                                FilterChip(
                                    selected = torchEnabled,
                                    onClick = onToggleTorch,
                                    label = { Text(if (torchEnabled) "LED-Licht ✓" else "LED-Licht", fontSize = 12.sp) },
                                )
                                OutlinedButton(
                                    onClick = onResetCalibration,
                                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                                ) {
                                    Text("Reset", fontSize = 12.sp)
                                }
                            }
                            Spacer(modifier = Modifier.height(6.dp))
                            Row(
                                modifier = Modifier.horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                FilledTonalButton(
                                    onClick = onStartPaperCalibration,
                                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                                ) {
                                    val label = when {
                                        paperCalibCountdownSec > 0 -> "Anlernen (${paperCalibCountdownSec}s)…"
                                        paperCalibrated -> "Papier ✓ (Neu 2s)"
                                        else -> "Papier anlernen (2s)"
                                    }
                                    Text(label, fontSize = 12.sp)
                                }
                                FilterChip(
                                    selected = hasReferenceBoard,
                                    onClick = onCaptureReferenceBoard,
                                    label = {
                                        Text(
                                            if (hasReferenceBoard) "Leere Tastatur ✓" else "Leere Tastatur",
                                            fontSize = 12.sp,
                                        )
                                    },
                                )
                            }
                        }
                    }

                    // RIGHT COLUMN: Touch Feel, Audio/SF2, Partner-PC, App Update
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight()
                            .verticalScroll(rememberScrollState()),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        SettingsSectionCard(title = "Anschlag-Empfindlichkeit (${(sensitivity * 100).roundToInt()}%)") {
                            Slider(
                                value = sensitivity,
                                onValueChange = onSensitivityChange,
                                valueRange = 0.1f..1.0f,
                            )
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                FilterChip(
                                    selected = micTriggerEnabled,
                                    onClick = onToggleMicTrigger,
                                    label = { Text("Mikro-Boost (opt.)", fontSize = 12.sp) },
                                )
                                FilterChip(
                                    selected = sustainEnabled,
                                    onClick = onToggleSustain,
                                    label = { Text("Sustain-Pedal", fontSize = 12.sp) },
                                )
                            }
                        }

                        SettingsSectionCard(title = "SoundFonts & Partner-PC") {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                FilledTonalButton(
                                    onClick = onOpenSf2Manager,
                                    modifier = Modifier.weight(1f),
                                ) {
                                    Text("SF2-Bänke & Katalog", fontSize = 12.sp, maxLines = 1)
                                }
                                FilterChip(
                                    selected = partnerLinkState != PartnerLinkState.IDLE,
                                    onClick = onTogglePartnerLink,
                                    label = {
                                        val label = when (partnerLinkState) {
                                            PartnerLinkState.IDLE -> "Partner-PC"
                                            PartnerLinkState.CONNECTING -> "Verbinde…"
                                            PartnerLinkState.WAITING_PC -> "Code: $partnerCode"
                                            PartnerLinkState.PAIRED -> "PC ✓ $partnerCode"
                                            PartnerLinkState.ERROR -> "PC Fehler"
                                        }
                                        Text(label, fontSize = 12.sp, maxLines = 1)
                                    },
                                )
                            }
                        }

                        SettingsSectionCard(title = "App-Updates (v$currentVersionName · Build $currentVersionCode)") {
                            val statusText = when (updateState) {
                                is UpdateUiState.Available -> "Neue Version v${updateState.update.versionName} verfügbar!"
                                is UpdateUiState.Downloading -> "Lädt herunter (${updateState.progress}%)…"
                                is UpdateUiState.NeedsInstallPermission -> "Installations-Freigabe erforderlich"
                                is UpdateUiState.ReadyToInstall -> "Update v${updateState.update.versionName} bereit zur Installation"
                                is UpdateUiState.UpToDate -> "App ist auf dem neuesten Stand"
                                is UpdateUiState.Error -> updateState.message
                                else -> "Automatische Updates über GitHub Releases"
                            }
                            Text(
                                text = statusText,
                                color = if (updateState is UpdateUiState.Available || updateState is UpdateUiState.ReadyToInstall) {
                                    Color(0xFF34D399)
                                } else {
                                    Color(0xFF94A3B8)
                                },
                                fontSize = 12.sp,
                            )
                            Spacer(modifier = Modifier.height(6.dp))
                            Button(
                                onClick = onOpenUpdateDialog,
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text("Update-Fenster öffnen", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SettingsSectionCard(
    title: String,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(Color(0xFF131B2B), RoundedCornerShape(12.dp))
            .padding(horizontal = 12.dp, vertical = 10.dp),
    ) {
        Text(
            text = title,
            color = Color(0xFFE2E8F0),
            fontSize = 12.sp,
            fontWeight = FontWeight.SemiBold,
        )
        Spacer(modifier = Modifier.height(6.dp))
        content()
    }
}

@Composable
private fun Sf2ManagerDialog(
    installedSoundFonts: List<InstalledSoundFont>,
    activeSoundFontName: String,
    onSelectInstalled: (InstalledSoundFont) -> Unit,
    downloadingSf2Id: String?,
    downloadingSf2Progress: Int,
    onDownloadItem: (Sf2CatalogItem) -> Unit,
    onOpenUrl: (String) -> Unit,
    onImportLocalSf2: () -> Unit,
    onDismiss: () -> Unit,
) {
    var activeTab by remember { mutableIntStateOf(0) } // 0 = Meine Bänke, 1 = Katalog
    var selectedCategory by remember { mutableStateOf(Sf2Category.ALL) }

    val filteredCatalog = remember(selectedCategory) {
        if (selectedCategory == Sf2Category.ALL) SoundFontCatalog.ITEMS
        else SoundFontCatalog.ITEMS.filter { it.category == selectedCategory }
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth(0.92f)
                .fillMaxHeight(0.88f),
            shape = RoundedCornerShape(16.dp),
            color = Color(0xFF0E1420),
            tonalElevation = 8.dp,
        ) {
            Column(modifier = Modifier.fillMaxSize().padding(14.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterChip(
                            selected = activeTab == 0,
                            onClick = { activeTab = 0 },
                            label = { Text("Meine SF2 (${installedSoundFonts.size})", fontSize = 12.sp) },
                        )
                        FilterChip(
                            selected = activeTab == 1,
                            onClick = { activeTab = 1 },
                            label = { Text("SF2-Katalog (${SoundFontCatalog.ITEMS.size})", fontSize = 12.sp) },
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

                Spacer(modifier = Modifier.height(8.dp))
                HorizontalDivider(color = Color(0xFF1E293B))

                if (activeTab == 0) {
                    Text(
                        text = "Alle importierten & geladenen .sf2-Dateien werden automatisch in Downloads/PaperPianoCV/ gesichert und bleiben auch bei einer Neuinstallation erhalten.",
                        color = Color(0xFF94A3B8),
                        fontSize = 11.sp,
                        modifier = Modifier.padding(vertical = 8.dp),
                    )
                    LazyColumn(
                        modifier = Modifier.fillMaxSize(),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        items(installedSoundFonts, key = { it.id }) { bank ->
                            val isActive = bank.fileName.equals(activeSoundFontName, ignoreCase = true)
                            val sizeMb = if (bank.sizeBytes > 0L) "%.1f MB".format(bank.sizeBytes / (1024f * 1024f)) else ""
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(Color(0xFF131B2B), RoundedCornerShape(10.dp))
                                    .padding(horizontal = 12.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Column(modifier = Modifier.weight(1f).padding(end = 10.dp)) {
                                    Text(
                                        text = bank.fileName,
                                        color = Color(0xFFF8FAFC),
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                    Text(
                                        text = listOf(bank.sourceLabel, sizeMb).filter { it.isNotEmpty() }.joinToString(" · "),
                                        color = Color(0xFF94A3B8),
                                        fontSize = 11.sp,
                                    )
                                }
                                if (isActive) {
                                    FilledTonalButton(onClick = {}, enabled = false) {
                                        Text("Aktiv ✓", fontSize = 12.sp)
                                    }
                                } else {
                                    Button(onClick = { onSelectInstalled(bank) }) {
                                        Text("Aktivieren", fontSize = 12.sp)
                                    }
                                }
                            }
                        }
                    }
                } else {
                    Spacer(modifier = Modifier.height(8.dp))
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Sf2Category.entries.forEach { cat ->
                            FilterChip(
                                selected = selectedCategory == cat,
                                onClick = { selectedCategory = cat },
                                label = { Text(cat.label, fontSize = 12.sp, maxLines = 1) },
                            )
                        }
                    }
                    Spacer(modifier = Modifier.height(8.dp))
                    LazyColumn(
                        modifier = Modifier.fillMaxSize(),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        items(filteredCatalog, key = { it.id }) { item ->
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
}

@Composable
private fun AppUpdateDialog(
    currentVersionName: String,
    currentVersionCode: Int,
    updateState: UpdateUiState,
    onCheckAgain: () -> Unit,
    onStartDownload: (AvailableUpdate) -> Unit,
    onOpenPermission: () -> Unit,
    onLaunchInstall: () -> Unit,
    onOpenBrowserFallback: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Surface(
            modifier = Modifier
                .widthIn(min = 360.dp, max = 540.dp)
                .fillMaxWidth(0.84f),
            shape = RoundedCornerShape(16.dp),
            color = Color(0xFF0E1420),
            tonalElevation = 10.dp,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column {
                        Text(
                            text = "App-Update · PaperPiano CV",
                            color = Color(0xFFF8FAFC),
                            fontSize = 16.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(
                            text = "Installierte Version: v$currentVersionName (Build $currentVersionCode)",
                            color = Color(0xFF94A3B8),
                            fontSize = 12.sp,
                        )
                    }
                    OutlinedButton(
                        onClick = onDismiss,
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                    ) {
                        Text("Schließen", fontSize = 12.sp)
                    }
                }

                HorizontalDivider(color = Color(0xFF1E293B))

                when (updateState) {
                    is UpdateUiState.Idle, is UpdateUiState.Checking -> {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            CircularProgressIndicator(modifier = Modifier.size(22.dp), strokeWidth = 2.5.dp)
                            Text(
                                text = "Suche nach neuer Version auf GitHub Releases…",
                                color = Color(0xFFCBD5E1),
                                fontSize = 13.sp,
                            )
                        }
                    }

                    is UpdateUiState.UpToDate -> {
                        Text(
                            text = "Du nutzt bereits die neueste Version (v${updateState.currentVersion}).",
                            color = Color(0xFF34D399),
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium,
                        )
                        Button(onClick = onCheckAgain, modifier = Modifier.fillMaxWidth()) {
                            Text("Erneut nach Updates suchen", fontSize = 13.sp)
                        }
                    }

                    is UpdateUiState.Available -> {
                        val sizeMb = if (updateState.update.apkSizeBytes > 0L) {
                            " · %.1f MB".format(updateState.update.apkSizeBytes / (1024f * 1024f))
                        } else ""
                        Text(
                            text = "Neue Version v${updateState.update.versionName} (Build ${updateState.update.versionCode})$sizeMb verfügbar!",
                            color = Color(0xFF34D399),
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Text(
                            text = if (updateState.partialDownloadedMb > 0.1f) {
                                "Bereits ${"%.1f".format(updateState.partialDownloadedMb)} MB gespeichert — Download wird exakt dort fortgesetzt."
                            } else {
                                "Deine gespeicherten SF2-SoundFonts bleiben in Downloads/PaperPianoCV sicher erhalten."
                            },
                            color = Color(0xFF94A3B8),
                            fontSize = 12.sp,
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Button(
                                onClick = { onStartDownload(updateState.update) },
                                modifier = Modifier.weight(1f),
                            ) {
                                Text(
                                    text = if (updateState.partialDownloadedMb > 0.1f) "Download fortsetzen" else "Herunterladen & installieren",
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                            OutlinedButton(
                                onClick = { onOpenBrowserFallback(updateState.update.apkUrl) },
                            ) {
                                Text("Browser", fontSize = 12.sp)
                            }
                        }
                    }

                    is UpdateUiState.Downloading -> {
                        Text(
                            text = "Lade Version v${updateState.update.versionName} herunter…",
                            color = Color(0xFF38BDF8),
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                        LinearProgressIndicator(
                            progress = { (updateState.progress / 100f).coerceIn(0f, 1f) },
                            modifier = Modifier.fillMaxWidth().height(8.dp),
                        )
                        val mbText = if (updateState.totalMb > 0f) {
                            "${updateState.progress}% · ${"%.1f".format(updateState.downloadedMb)} / ${"%.1f".format(updateState.totalMb)} MB (wird zwischengespeichert)"
                        } else {
                            "${"%.1f".format(updateState.downloadedMb)} MB geladen…"
                        }
                        Text(text = mbText, color = Color(0xFFCBD5E1), fontSize = 12.sp)
                    }

                    is UpdateUiState.NeedsInstallPermission -> {
                        Text(
                            text = "Update v${updateState.update.versionName} ist fertig geladen (100%)!",
                            color = Color(0xFF34D399),
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Text(
                            text = "Android benötigt einmalig die Freigabe „Aus dieser Quelle zulassen“. Falls Android die App dabei kurz neu startet, bleibt die fertige APK gespeichert und du kannst danach direkt auf „Jetzt installieren“ tippen.",
                            color = Color(0xFFE2E8F0),
                            fontSize = 12.sp,
                        )
                        Button(onClick = onOpenPermission, modifier = Modifier.fillMaxWidth()) {
                            Text("Installations-Freigabe öffnen", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }

                    is UpdateUiState.ReadyToInstall -> {
                        Text(
                            text = "Update v${updateState.update.versionName} ist fertig geladen & bereit!",
                            color = Color(0xFF34D399),
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Text(
                            text = "Hinweis beim ersten Umstieg auf die feste Signatur: Falls Android einmalig einen Paketkonflikt meldet, App kurz deinstallieren & APK installieren – deine SF2-Dateien bleiben in Downloads/PaperPianoCV erhalten.",
                            color = Color(0xFF94A3B8),
                            fontSize = 11.sp,
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Button(
                                onClick = onLaunchInstall,
                                modifier = Modifier.weight(1f),
                            ) {
                                Text("Jetzt installieren", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                            }
                            OutlinedButton(
                                onClick = { onOpenBrowserFallback(updateState.update.apkUrl) },
                            ) {
                                Text("Browser", fontSize = 12.sp)
                            }
                        }
                    }

                    is UpdateUiState.Error -> {
                        Text(
                            text = updateState.message,
                            color = Color(0xFFF87171),
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium,
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Button(onClick = onCheckAgain, modifier = Modifier.weight(1f)) {
                                Text("Erneut versuchen", fontSize = 13.sp)
                            }
                            if (updateState.fallbackUrl != null) {
                                OutlinedButton(
                                    onClick = { onOpenBrowserFallback(updateState.fallbackUrl) },
                                ) {
                                    Text("Im Browser laden", fontSize = 12.sp)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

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

/**
 * Exact closed-form 3x3 projective homography mapping unit square (0,0)-(1,0)-(1,1)-(0,1)
 * onto screen quad (p0, p1, p2, p3). Matches OpenCV's Calib3d.findHomography identically so
 * drawn keys align with printed paper lines and finger hit-testing at any camera tilt angle.
 */
private fun computeUnitSquareProjective(
    p0: Offset,
    p1: Offset,
    p2: Offset,
    p3: Offset,
): (Float, Float) -> Offset {
    val x0 = p0.x.toDouble()
    val y0 = p0.y.toDouble()
    val x1 = p1.x.toDouble()
    val y1 = p1.y.toDouble()
    val x2 = p2.x.toDouble()
    val y2 = p2.y.toDouble()
    val x3 = p3.x.toDouble()
    val y3 = p3.y.toDouble()

    val dx1 = x1 - x2
    val dy1 = y1 - y2
    val dx2 = x3 - x2
    val dy2 = y3 - y2
    val sx = x0 - x1 + x2 - x3
    val sy = y0 - y1 + y2 - y3
    val det = dx1 * dy2 - dx2 * dy1

    if (kotlin.math.abs(det) < 1e-6) {
        return { u, v ->
            val topX = p0.x + (p1.x - p0.x) * u
            val topY = p0.y + (p1.y - p0.y) * u
            val botX = p3.x + (p2.x - p3.x) * u
            val botY = p3.y + (p2.y - p3.y) * u
            Offset(topX + (botX - topX) * v, topY + (botY - topY) * v)
        }
    }

    val g = (sx * dy2 - sy * dx2) / det
    val h = (dx1 * sy - dy1 * sx) / det
    val a = x1 - x0 + g * x1
    val b = x3 - x0 + h * x3
    val c = x0
    val d = y1 - y0 + g * y1
    val e = y3 - y0 + h * y3
    val f = y0

    return { u, v ->
        val ud = u.toDouble()
        val vd = v.toDouble()
        val denom = g * ud + h * vd + 1.0
        if (kotlin.math.abs(denom) < 1e-6) {
            p0
        } else {
            Offset(((a * ud + b * vd + c) / denom).toFloat(), ((d * ud + e * vd + f) / denom).toFloat())
        }
    }
}
