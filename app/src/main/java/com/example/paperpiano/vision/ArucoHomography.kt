package com.example.paperpiano.vision

import com.example.paperpiano.logic.KeyboardMapper
import org.opencv.calib3d.Calib3d
import org.opencv.core.Core
import org.opencv.core.Mat
import org.opencv.core.MatOfPoint2f
import org.opencv.core.Point
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import org.opencv.objdetect.ArucoDetector
import org.opencv.objdetect.DetectorParameters
import org.opencv.objdetect.Objdetect
import kotlin.math.abs
import kotlin.math.asin
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

data class Point2f(val x: Float, val y: Float)

data class FingertipProjection(val u: Float, val v: Float, val verticalScale: Float, val nearEdgeDirection: Float)

data class ArucoUpdateResult(
    val updated: Boolean,
    val visibleMarkerIds: Set<Int>,
    val trackedCount: Int,
    val linesLocked: Boolean = false,
    val estimatedTiltDeg: Float = 75f,
    val requestFlipX: Boolean = false,
    val requestFlipY: Boolean = false,
)

/**
 * Modul B: Hybride Punkt- + Linien-Selbstkalibrierung & Thread-sichere 3x3-Homography (OpenCV 4.10.0)
 * 1) Punkte: Erkennt die 4 gedruckten ArUco-Marker (DICT_4X4_50, IDs 0..3) mit Subpixel-Refinement.
 * 2) Rahmen-Linien: Misst direkt im Kamerabild alle 4 gedruckten Klaviatur-Außenlinien (oben, unten, links, rechts)
 *    per robustem Median/MAD-Linienfit (ignoriert Hände/Finger auf den Tasten!) und berechnet die exakten Schnittpunkte.
 * 3) Tasten-Linien (Schwarze-Tasten-Gitter): Korreliert das gemessene 2-3-2-3-2-3-Tastenprofil gegen die exakte
 *    aktive Tastengeometrie für die horizontale Ausrichtung.
 * 4) Thread-Sicherheit: Speichert die 3x3-Homography als unveränderliches @Volatile DoubleArray(9) —
 *    kein nativer OpenCV-Mat-Konflikt (kein SIGSEGV!) zwischen Kamera-Thread und MediaPipe-Thread!
 */
class ArucoHomography(initialKeyboardSize: Int = 61) {
    private val dictionary = Objdetect.getPredefinedDictionary(Objdetect.DICT_4X4_50)
    private val detector = ArucoDetector(dictionary, createTunedParameters())
    private val localContrast = Imgproc.createCLAHE(2.0, Size(8.0, 8.0))

    @Volatile
    var isLocked: Boolean = false

    @Volatile
    var corners: List<Point2f> = listOf(
        Point2f(0.085f, 0.25f), // ID 0: Top-Left
        Point2f(0.915f, 0.25f), // ID 1: Top-Right
        Point2f(0.955f, 0.78f), // ID 2: Bottom-Right
        Point2f(0.045f, 0.78f), // ID 3: Bottom-Left
    )
        private set

    @Volatile
    var linesLocked: Boolean = false
        private set

    @Volatile
    var estimatedTiltDeg: Float = 75f
        private set

    // Immutable lock-free 3x3 projective matrices (row-major 9 doubles)
    @Volatile
    private var transform: Pair<DoubleArray, DoubleArray>? = null

    private data class TrackedMarker(
        val innerEdgeCorner: Point2f,
        val localInwardDir: Point2f,
        val localWidth: Float,
        val lastSeenMs: Long,
    )

    private val trackedMarkers = arrayOfNulls<TrackedMarker>(4)
    private var lastCompleteQuad: List<Point2f>? = null
    private var lastCompleteMs = 0L
    private var lineConfidence = 0
    private var frameAspect = 16f / 9f

    // Smoothed sub-key alignment from black-key column line correlation
    private var smoothKeyShiftU: Float = 0f
    private var smoothKeyScaleU: Float = 1f

    // Hysteresis + cooldown for one-shot full-pipeline bitmap flip requests
    private var pendingFlipX: Boolean = false
    private var pendingFlipY: Boolean = false
    private var pendingFlipFrames: Int = 0
    private var lastFlipRequestMs: Long = 0L

    private var profileKeyboardSize = initialKeyboardSize
    private val blackKeyProfiles = mapOf(61 to buildIdealBlackKeyProfile(61), 88 to buildIdealBlackKeyProfile(88))

    companion object {
        private const val MARKER_TO_KB_GAP_RATIO = 0.146f
        private const val MARKER_MEMORY_MS = 900L
        private const val FLIP_COOLDOWN_MS = 1_200L
        private const val KEY_PROFILE_BINS_PER_WHITE_KEY = 8
    }

    init {
        recomputeFromCorners(corners)
    }

    private fun createTunedParameters(): DetectorParameters {
        return DetectorParameters().apply {
            set_minMarkerPerimeterRate(0.008)
            set_maxMarkerPerimeterRate(4.0)
            set_adaptiveThreshWinSizeMin(3)
            set_adaptiveThreshWinSizeMax(39)
            set_adaptiveThreshWinSizeStep(6)
            set_adaptiveThreshConstant(7.0)
            set_polygonalApproxAccuracyRate(0.05)
            set_minCornerDistanceRate(0.012)
            set_perspectiveRemovePixelPerCell(8)
            set_perspectiveRemoveIgnoredMarginPerCell(0.25)
            set_minDistanceToBorder(1)
            set_errorCorrectionRate(0.8)
            set_cornerRefinementMethod(Objdetect.CORNER_REFINE_SUBPIX)
            set_cornerRefinementWinSize(5)
            set_cornerRefinementMaxIterations(30)
        }
    }

    @Synchronized
    fun resetMemory() {
        for (i in 0..3) {
            trackedMarkers[i] = null
        }
        smoothKeyShiftU = 0f
        smoothKeyScaleU = 1f
        lastCompleteQuad = null
        lineConfidence = 0
        linesLocked = false
        pendingFlipX = false
        pendingFlipY = false
        pendingFlipFrames = 0
    }

    @Synchronized
    fun updateManualCorners(newCorners: List<Point2f>) {
        if (newCorners.size != 4 || isLocked) return
        corners = newCorners
        linesLocked = false
        lineConfidence = 0
        lastCompleteQuad = null
        recomputeFromCorners(newCorners)
    }

    @Synchronized
    fun updateKeyboardSize(size: Int) {
        if (size == profileKeyboardSize) return
        profileKeyboardSize = size
        smoothKeyShiftU = 0f
        smoothKeyScaleU = 1f
        lineConfidence = 0
        linesLocked = false
        estimatedTiltDeg = estimateCameraTiltDeg(corners)
    }

    @Synchronized
    fun detectAndUpdate(grayMat: Mat, frameWidth: Int, frameHeight: Int): ArucoUpdateResult {
        if (frameWidth <= 0 || frameHeight <= 0 || grayMat.empty()) {
            return ArucoUpdateResult(false, emptySet(), 0, linesLocked, estimatedTiltDeg)
        }
        frameAspect = frameWidth.toFloat() / frameHeight

        val detections = mutableMapOf<Int, List<Point2f>>()
        fun detect(image: Mat) {
            val detectedCorners = ArrayList<Mat>()
            val ids = Mat()
            try {
                detector.detectMarkers(image, detectedCorners, ids)
                for (i in 0 until ids.rows()) {
                    val id = ids.get(i, 0)[0].toInt()
                    if (id !in 0..3 || id in detections) continue
                    detections[id] = List(4) { index ->
                        val xy = detectedCorners[i].get(0, index)
                        Point2f((xy[0] / frameWidth).toFloat(), (xy[1] / frameHeight).toFloat())
                    }
                }
            } finally {
                ids.release()
                detectedCorners.forEach { it.release() }
            }
        }
        try {
            detect(grayMat)
        } catch (_: Exception) {
        }
        if (detections.size < 4) {
            val normalized = Mat()
            try {
                localContrast.apply(grayMat, normalized)
                detect(normalized)
            } catch (_: Exception) {
            } finally {
                normalized.release()
            }
        }

        val nowMs = System.currentTimeMillis()
        val visibleIds = HashSet<Int>()

        for ((id, marker) in detections) {
            val (tl, tr, br, bl) = marker

            val (innerCorner, rawDir) = when (id) {
                0 -> Pair(tr, Point2f(tr.x - tl.x, tr.y - tl.y))
                1 -> Pair(tl, Point2f(tl.x - tr.x, tl.y - tr.y))
                2 -> Pair(bl, Point2f(bl.x - br.x, bl.y - br.y))
                else -> Pair(br, Point2f(br.x - bl.x, br.y - bl.y))
            }

            val width = hypot(rawDir.x, rawDir.y).coerceAtLeast(1e-4f)
            val unitDir = Point2f(rawDir.x / width, rawDir.y / width)

            visibleIds.add(id)
            val prev = trackedMarkers[id]
            trackedMarkers[id] = if (prev == null || nowMs - prev.lastSeenMs > MARKER_MEMORY_MS) {
                TrackedMarker(innerCorner, unitDir, width, nowMs)
            } else {
                val dist = hypot(innerCorner.x - prev.innerEdgeCorner.x, innerCorner.y - prev.innerEdgeCorner.y)
                when {
                    dist < 0.0012f -> prev.copy(lastSeenMs = nowMs)
                    dist > 0.022f -> TrackedMarker(
                        innerEdgeCorner = Point2f(
                            prev.innerEdgeCorner.x * 0.40f + innerCorner.x * 0.60f,
                            prev.innerEdgeCorner.y * 0.40f + innerCorner.y * 0.60f,
                        ),
                        localInwardDir = Point2f(
                            prev.localInwardDir.x * 0.45f + unitDir.x * 0.55f,
                            prev.localInwardDir.y * 0.45f + unitDir.y * 0.55f,
                        ),
                        localWidth = prev.localWidth * 0.45f + width * 0.55f,
                        lastSeenMs = nowMs,
                    )
                    else -> TrackedMarker(
                        innerEdgeCorner = Point2f(
                            prev.innerEdgeCorner.x * 0.76f + innerCorner.x * 0.24f,
                            prev.innerEdgeCorner.y * 0.76f + innerCorner.y * 0.24f,
                        ),
                        localInwardDir = Point2f(
                            prev.localInwardDir.x * 0.76f + unitDir.x * 0.24f,
                            prev.localInwardDir.y * 0.76f + unitDir.y * 0.24f,
                        ),
                        localWidth = prev.localWidth * 0.76f + width * 0.24f,
                        lastSeenMs = nowMs,
                    )
                }
            }
        }

        if (isLocked || visibleIds.size < 3) {
            if (!isLocked) updateLineConfidence(false)
            return ArucoUpdateResult(false, visibleIds, visibleIds.size, linesLocked, estimatedTiltDeg)
        }

        val active = arrayOfNulls<TrackedMarker>(4)
        var validCount = 0
        for (i in 0..3) {
            val m = trackedMarkers[i]
            if (m != null && i in visibleIds) {
                active[i] = m
                validCount++
            }
        }

        val topLineDir = unitVector(active[0]?.innerEdgeCorner, active[1]?.innerEdgeCorner)
        val bottomLineDir = unitVector(active[3]?.innerEdgeCorner, active[2]?.innerEdgeCorner)

        val resolved = arrayOfNulls<Point2f>(4)
        for (i in 0..3) {
            val m = active[i] ?: continue
            val inwardDir = when (i) {
                0 -> topLineDir ?: m.localInwardDir
                1 -> topLineDir?.let { Point2f(-it.x, -it.y) } ?: m.localInwardDir
                2 -> bottomLineDir?.let { Point2f(-it.x, -it.y) } ?: m.localInwardDir
                else -> bottomLineDir ?: m.localInwardDir
            }
            val gapStep = m.localWidth * MARKER_TO_KB_GAP_RATIO
            resolved[i] = Point2f(
                (m.innerEdgeCorner.x + inwardDir.x * gapStep).coerceIn(0.005f, 0.995f),
                (m.innerEdgeCorner.y + inwardDir.y * gapStep).coerceIn(0.005f, 0.995f),
            )
        }

        val previousQuad = lastCompleteQuad?.takeIf { nowMs - lastCompleteMs <= MARKER_MEMORY_MS }
        if (validCount == 4 && previousQuad != null) {
            val shifts = resolved.mapIndexed { i, point ->
                hypot(point!!.x - previousQuad[i].x, point.y - previousQuad[i].y)
            }
            val biggest = shifts.indices.maxByOrNull { shifts[it] }!!
            if (shifts[biggest] > 0.04f && shifts.indices.all { it == biggest || shifts[it] < 0.016f }) {
                resolved[biggest] = null
                validCount = 3
            }
        }
        if (validCount == 3) {
            val missing = resolved.indexOfFirst { it == null }
            resolved[missing] = when {
                previousQuad != null -> predictMissingCorner(previousQuad, resolved, missing)
                lastCompleteQuad == null -> completeInitialQuad(resolved, active, missing)
                else -> null
            }
        }

        if (resolved.all { it != null }) {
            val arucoOrdered = listOf(resolved[0]!!, resolved[1]!!, resolved[2]!!, resolved[3]!!)
            if (isValidConvexQuad(arucoOrdered)) {
                if (validCount == 4) {
                    lastCompleteQuad = arucoOrdered
                    lastCompleteMs = nowMs
                }
                // Check orientation flip first using ArUco points
                val wantFlipX = (arucoOrdered[0].x + arucoOrdered[3].x) > (arucoOrdered[1].x + arucoOrdered[2].x)
                val wantFlipY = (arucoOrdered[0].y + arucoOrdered[1].y) > (arucoOrdered[2].y + arucoOrdered[3].y)
                var reqX = false
                var reqY = false
                if (wantFlipX || wantFlipY) {
                    if (wantFlipX == pendingFlipX && wantFlipY == pendingFlipY) {
                        pendingFlipFrames++
                        if (pendingFlipFrames >= 3 && nowMs - lastFlipRequestMs >= FLIP_COOLDOWN_MS) {
                            reqX = wantFlipX
                            reqY = wantFlipY
                            lastFlipRequestMs = nowMs
                            pendingFlipFrames = 0
                        }
                    } else {
                        pendingFlipX = wantFlipX
                        pendingFlipY = wantFlipY
                        pendingFlipFrames = 1
                    }
                    // Update baseline corners while flip is pending
                    updateLineConfidence(false)
                    corners = arucoOrdered
                    recomputeFromCorners(arucoOrdered)
                    return ArucoUpdateResult(
                        updated = true,
                        visibleMarkerIds = visibleIds,
                        trackedCount = validCount,
                        linesLocked = false,
                        estimatedTiltDeg = estimatedTiltDeg,
                        requestFlipX = reqX,
                        requestFlipY = reqY,
                    )
                } else {
                    pendingFlipX = false
                    pendingFlipY = false
                    pendingFlipFrames = 0
                }

                // Step 2: Refine quad by measuring the ACTUAL printed 4 border lines + black-key column lines!
                val (finalQuad, measuredLinesOk) = refineWithPrintedLines(grayMat, frameWidth, frameHeight, arucoOrdered)
                updateLineConfidence(measuredLinesOk)
                val maxMovement = corners.indices.maxOf { hypot(corners[it].x - finalQuad[it].x, corners[it].y - finalQuad[it].y) }
                if (!(linesLocked && !measuredLinesOk && maxMovement < 0.035f)) {
                    val blend = if (maxMovement < 0.04f) 0.35f else 1f
                    corners = List(4) { i ->
                        Point2f(
                            corners[i].x + (finalQuad[i].x - corners[i].x) * blend,
                            corners[i].y + (finalQuad[i].y - corners[i].y) * blend,
                        )
                    }
                    recomputeFromCorners(corners)
                }
                return ArucoUpdateResult(true, visibleIds, validCount, linesLocked, estimatedTiltDeg)
            }
        }

        updateLineConfidence(false)
        return ArucoUpdateResult(false, visibleIds, validCount, linesLocked, estimatedTiltDeg)
    }

    private fun completeInitialQuad(current: Array<Point2f?>, markers: Array<TrackedMarker?>, missing: Int): Point2f? {
        val rowMate = missing xor 1
        val opposite = (missing + 2) % 4
        val columnMate = opposite xor 1
        val row = current[rowMate]!!
        val diagonal = current[opposite]!!
        val column = current[columnMate]!!
        val dx = column.x - diagonal.x
        val dy = column.y - diagonal.y
        val parallelogram = Point2f(row.x + dx, row.y + dy)
        val rowMarker = markers[rowMate]
        val diagonalMarker = markers[opposite]
        if (rowMarker != null && diagonalMarker != null) {
            val rowSpan = hypot(dx, dy)
            val ratio = (rowMarker.localWidth / diagonalMarker.localWidth).coerceIn(0.88f, 1.12f)
            val refined = Point2f(
                row.x + rowMarker.localInwardDir.x * rowSpan * ratio,
                row.y + rowMarker.localInwardDir.y * rowSpan * ratio,
            )
            if (hypot(refined.x - parallelogram.x, refined.y - parallelogram.y) <= rowSpan * 0.15f &&
                isValidConvexQuad(List(4) { i -> if (i == missing) refined else current[i]!! })
            ) return refined
        }
        return parallelogram.takeIf { isValidConvexQuad(List(4) { i -> if (i == missing) it else current[i]!! }) }
    }

    private fun predictMissingCorner(previous: List<Point2f>, current: Array<Point2f?>, missing: Int): Point2f? {
        val indices = current.indices.filter { it != missing }
        val (i, j, k) = indices
        val a = previous[i]
        val b = previous[j]
        val c = previous[k]
        val target = previous[missing]
        val determinant = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)
        if (abs(determinant) < 1e-5f) return null
        val s = ((target.x - a.x) * (c.y - a.y) - (target.y - a.y) * (c.x - a.x)) / determinant
        val t = ((b.x - a.x) * (target.y - a.y) - (b.y - a.y) * (target.x - a.x)) / determinant
        val p = current[i]!!
        val q = current[j]!!
        val r = current[k]!!
        val x = p.x + s * (q.x - p.x) + t * (r.x - p.x)
        val y = p.y + s * (q.y - p.y) + t * (r.y - p.y)
        return if (x in 0f..1f && y in 0f..1f && hypot(x - target.x, y - target.y) < 0.09f) Point2f(x, y) else null
    }

    private fun updateLineConfidence(matched: Boolean) {
        lineConfidence = (lineConfidence + if (matched) 2 else -1).coerceIn(0, 8)
        if (lineConfidence >= 6) linesLocked = true
        if (lineConfidence <= 2) linesLocked = false
    }

    // ── PRINTED LINE MEASUREMENT (4 Border Lines + Black-Key Columns) ──

    private data class Line2D(val a: Float, val b: Float, val c: Float) // a*x + b*y + c = 0 (in pixel coords)

    private fun refineWithPrintedLines(
        grayMat: Mat,
        w: Int,
        h: Int,
        arucoQuad: List<Point2f>,
    ): Pair<List<Point2f>, Boolean> {
        val grayBytes = ByteArray(w * h)
        grayMat.get(0, 0, grayBytes)

        val pxQuad = arucoQuad.map { Point2f(it.x * w, it.y * h) }
        val projectedDepth = min(hypot(pxQuad[3].x - pxQuad[0].x, pxQuad[3].y - pxQuad[0].y),
            hypot(pxQuad[2].x - pxQuad[1].x, pxQuad[2].y - pxQuad[1].y))
        val searchHoriz = min(min(w, h) * 0.022f, projectedDepth * 0.28f).roundToInt().coerceIn(2, 18)
        val searchVert = (min(w, h) * 0.026f).roundToInt().coerceIn(8, 22)

        // Measure the 4 printed outer keyboard border lines directly from pixel gradients
        val topLine = fitPrintedBorderLine(grayBytes, w, h, pxQuad[0], pxQuad[1], stations = 24, searchPx = searchHoriz)
        val bottomLine = fitPrintedBorderLine(grayBytes, w, h, pxQuad[3], pxQuad[2], stations = 24, searchPx = searchHoriz)
        val leftLine = fitPrintedBorderLine(grayBytes, w, h, pxQuad[0], pxQuad[3], stations = 14, searchPx = searchVert)
        val rightLine = fitPrintedBorderLine(grayBytes, w, h, pxQuad[1], pxQuad[2], stations = 14, searchPx = searchVert)

        var linesFound = 0
        if (topLine != null) linesFound++
        if (bottomLine != null) linesFound++
        if (leftLine != null) linesFound++
        if (rightLine != null) linesFound++

        val tLine = topLine ?: lineFromPoints(pxQuad[0], pxQuad[1])
        val bLine = bottomLine ?: lineFromPoints(pxQuad[3], pxQuad[2])
        val lLine = leftLine ?: lineFromPoints(pxQuad[0], pxQuad[3])
        val rLine = rightLine ?: lineFromPoints(pxQuad[1], pxQuad[2])

        var refinedQuad = arucoQuad
        var borderOk = false
        var keyVerified = false
        if (linesFound >= 2 && tLine != null && bLine != null && lLine != null && rLine != null) {
            val c0 = intersectLines(tLine, lLine)
            val c1 = intersectLines(tLine, rLine)
            val c2 = intersectLines(bLine, rLine)
            val c3 = intersectLines(bLine, lLine)
            if (c0 != null && c1 != null && c2 != null && c3 != null) {
                val cand = listOf(
                    Point2f((c0.x / w).coerceIn(0.005f, 0.995f), (c0.y / h).coerceIn(0.005f, 0.995f)),
                    Point2f((c1.x / w).coerceIn(0.005f, 0.995f), (c1.y / h).coerceIn(0.005f, 0.995f)),
                    Point2f((c2.x / w).coerceIn(0.005f, 0.995f), (c2.y / h).coerceIn(0.005f, 0.995f)),
                    Point2f((c3.x / w).coerceIn(0.005f, 0.995f), (c3.y / h).coerceIn(0.005f, 0.995f)),
                )
                val maxShift = (0..3).maxOf { hypot(cand[it].x - arucoQuad[it].x, cand[it].y - arucoQuad[it].y) }
                if (maxShift < 0.036f && isValidConvexQuad(cand)) {
                    // Blend strongly toward the measured border lines for jitter-free lock
                    refinedQuad = List(4) { i ->
                        Point2f(
                            arucoQuad[i].x * 0.20f + cand[i].x * 0.80f,
                            arucoQuad[i].y * 0.20f + cand[i].y * 0.80f,
                        )
                    }
                    borderOk = true
                }
            }
        }

        // Step 3: Measure the printed black-key columns.
        val tempH = computeHomographyArrays(refinedQuad)?.first
        if (tempH != null) {
            val keyMatch = measureBlackKeyColumnAlignment(grayBytes, w, h, tempH)
            if (keyMatch != null) {
                val (bestShift, bestScale) = keyMatch
                smoothKeyShiftU = smoothKeyShiftU * 0.78f + bestShift * 0.22f
                smoothKeyScaleU = smoothKeyScaleU * 0.78f + bestScale * 0.22f
                val uLeft = (smoothKeyShiftU + (1f - smoothKeyScaleU) * 0.5f).coerceIn(-0.016f, 0.016f)
                val uRight = (1f + smoothKeyShiftU - (1f - smoothKeyScaleU) * 0.5f).coerceIn(0.984f, 1.016f)
                val adjusted = listOf(
                    projectWithH(tempH, uLeft, 0f),
                    projectWithH(tempH, uRight, 0f),
                    projectWithH(tempH, uRight, 1f),
                    projectWithH(tempH, uLeft, 1f),
                )
                if (adjusted.all { it != null } && isValidConvexQuad(adjusted.filterNotNull())) {
                    refinedQuad = adjusted.filterNotNull().map {
                        Point2f(it.x.coerceIn(0.005f, 0.995f), it.y.coerceIn(0.005f, 0.995f))
                    }
                    keyVerified = true
                }
            }
        }

        return if (keyVerified) Pair(refinedQuad, borderOk) else Pair(arucoQuad, false)
    }

    /**
     * Scans perpendicular intensity profiles along an expected printed dark border line,
     * finds local dark peaks (printed stroke), rejects finger/shadow outliers via median+MAD,
     * and fits a sub-pixel line equation.
     */
    private fun fitPrintedBorderLine(
        gray: ByteArray,
        w: Int,
        h: Int,
        pStart: Point2f,
        pEnd: Point2f,
        stations: Int,
        searchPx: Int,
    ): Line2D? {
        val dx = pEnd.x - pStart.x
        val dy = pEnd.y - pStart.y
        val len = hypot(dx, dy)
        if (len < 30f) return null

        val ux = dx / len
        val uy = dy / len
        // Unit normal perpendicular to segment
        val nx = -uy
        val ny = ux

        val sampleT = ArrayList<Float>(stations)
        val sampleOff = ArrayList<Float>(stations)

        for (i in 0 until stations) {
            val t = 0.08f + 0.84f * (i.toFloat() / (stations - 1).coerceAtLeast(1))
            val bx = pStart.x + dx * t
            val by = pStart.y + dy * t

            var minVal = 255f
            var maxVal = 0f
            var bestOff = 0
            val profile = FloatArray(searchPx * 2 + 1)
            var outOfBounds = false

            for (k in -searchPx..searchPx) {
                val sx = (bx + nx * k).roundToInt()
                val sy = (by + ny * k).roundToInt()
                if (sx < 1 || sx >= w - 1 || sy < 1 || sy >= h - 1) {
                    outOfBounds = true
                    break
                }
                val lum = (gray[sy * w + sx].toInt() and 0xFF).toFloat()
                profile[k + searchPx] = lum
                if (lum < minVal) {
                    minVal = lum
                    bestOff = k
                }
                if (lum > maxVal) maxVal = lum
            }
            if (outOfBounds) continue

            // Require clear dark printed line contrast against paper background
            val contrast = maxVal - minVal
            if (contrast < 30f || maxVal < 85f) continue

            // Sub-pixel parabolic refinement around dark line minimum
            val idx = bestOff + searchPx
            var subOff = bestOff.toFloat()
            if (idx in 1 until profile.lastIndex) {
                val yL = profile[idx - 1]
                val yC = profile[idx]
                val yR = profile[idx + 1]
                val denom = yL - 2f * yC + yR
                if (denom > 1f) {
                    subOff += ((yL - yR) / (2f * denom)).coerceIn(-0.5f, 0.5f)
                }
            }
            sampleT.add(t)
            sampleOff.add(subOff)
        }

        if (sampleOff.size < max(5, (stations * 0.42f).toInt())) return null

        // Robust median + MAD outlier rejection (ignores hands covering part of the border!)
        val sorted = sampleOff.sorted()
        val median = sorted[sorted.size / 2]
        val absDevs = sampleOff.map { abs(it - median) }.sorted()
        val mad = absDevs[absDevs.size / 2]
        val inlierTol = max(2.2f, mad * 2.5f)

        var sumT = 0f
        var sumO = 0f
        var sumTT = 0f
        var sumTO = 0f
        var count = 0
        for (i in sampleOff.indices) {
            val o = sampleOff[i]
            if (abs(o - median) <= inlierTol) {
                val t = sampleT[i] - 0.5f
                sumT += t
                sumO += o
                sumTT += t * t
                sumTO += t * o
                count++
            }
        }
        if (count < max(4, (stations * 0.38f).toInt())) return null

        val meanT = sumT / count
        val meanO = sumO / count
        val varT = sumTT - count * meanT * meanT
        val slope = if (varT > 1e-4f) (sumTO - count * meanT * meanO) / varT else 0f
        // Reject steep tilted noise lines
        if (abs(slope) > searchPx * 1.1f || abs(meanO) > searchPx * 0.9f) return null

        val off0 = meanO + slope * (-0.5f - meanT)
        val off1 = meanO + slope * (0.5f - meanT)
        val q0 = Point2f(pStart.x + nx * off0, pStart.y + ny * off0)
        val q1 = Point2f(pEnd.x + nx * off1, pEnd.y + ny * off1)
        return lineFromPoints(q0, q1)
    }

    /**
     * Correlates the printed black-key columns with the active keyboard profile.
     */
    private fun measureBlackKeyColumnAlignment(
        gray: ByteArray,
        w: Int,
        h: Int,
        hMat: DoubleArray,
    ): Pair<Float, Float>? {
        val idealBlackKeyMask = blackKeyProfiles.getValue(profileKeyboardSize)
        val bins = idealBlackKeyMask.size
        val observed = FloatArray(bins)
        val sampleVs = floatArrayOf(0.16f, 0.28f, 0.40f)
        var meanObs = 0f

        for (i in 0 until bins) {
            val u = (i + 0.5f) / bins.toFloat()
            var lumSum = 0f
            var valid = 0
            for (v in sampleVs) {
                val p = projectWithH(hMat, u, v) ?: continue
                val px = (p.x * w).roundToInt()
                val py = (p.y * h).roundToInt()
                if (px in 0 until w && py in 0 until h) {
                    lumSum += (gray[py * w + px].toInt() and 0xFF)
                    valid++
                }
            }
            // Invert luminance so black keys = high positive signal
            val darkness = if (valid > 0) 1f - (lumSum / (valid * 255f)) else 0f
            observed[i] = darkness
            meanObs += darkness
        }
        meanObs /= bins

        var varObs = 0f
        for (i in 0 until bins) {
            val d = observed[i] - meanObs
            observed[i] = d
            varObs += d * d
        }
        if (varObs < 0.25f) return null
        val normObs = sqrt(varObs)

        var bestCorr = 0.46f // Minimum correlation threshold so covered boards aren't shifted
        var bestShift = 0f
        var bestScale = 1f

        // Coarse-to-fine search over small shift (±0.014 u) and scale (±0.012)
        val scales = floatArrayOf(0.990f, 0.995f, 1.000f, 1.005f, 1.010f)
        for (sc in scales) {
            for (shIdx in -8..8) {
                val sh = shIdx * 0.0017f
                var dot = 0f
                var normT = 0f
                for (i in 0 until bins) {
                    val uNorm = (i + 0.5f) / bins.toFloat()
                    val uMapped = (uNorm - 0.5f) * sc + 0.5f + sh
                    val tIdx = (uMapped * bins).toInt()
                    if (tIdx in 0 until bins) {
                        val tv = idealBlackKeyMask[tIdx]
                        dot += observed[i] * tv
                        normT += tv * tv
                    }
                }
                if (normT > 1e-3f) {
                    val corr = dot / (normObs * sqrt(normT))
                    if (corr > bestCorr) {
                        bestCorr = corr
                        bestShift = sh
                        bestScale = sc
                    }
                }
            }
        }

        return if (bestCorr > 0.46f) Pair(bestShift, bestScale) else null
    }

    private fun buildIdealBlackKeyProfile(keyboardSize: Int): FloatArray {
        val keys = KeyboardMapper(keyboardSize = keyboardSize).keys
        val blackKeys = keys.filter { it.isBlack }
        val bins = keys.count { !it.isBlack } * KEY_PROFILE_BINS_PER_WHITE_KEY
        val arr = FloatArray(bins)
        var sum = 0f
        for (i in 0 until bins) {
            val u = (i + 0.5f) / bins.toFloat()
            val hit = blackKeys.any { u in it.u0..it.u1 }
            arr[i] = if (hit) 1f else 0f
            sum += arr[i]
        }
        val mean = sum / bins
        for (i in 0 until bins) arr[i] -= mean
        return arr
    }

    private fun lineFromPoints(p1: Point2f, p2: Point2f): Line2D? {
        val a = p1.y - p2.y
        val b = p2.x - p1.x
        val norm = hypot(a, b)
        if (norm < 1e-4f) return null
        val c = p1.x * p2.y - p2.x * p1.y
        return Line2D(a / norm, b / norm, c / norm)
    }

    private fun intersectLines(l1: Line2D, l2: Line2D): Point2f? {
        val det = l1.a * l2.b - l2.a * l1.b
        if (abs(det) < 1e-4f) return null
        val x = (l1.b * l2.c - l2.b * l1.c) / det
        val y = (l2.a * l1.c - l1.a * l2.c) / det
        return Point2f(x, y)
    }

    private fun unitVector(from: Point2f?, to: Point2f?): Point2f? {
        if (from == null || to == null) return null
        val dx = to.x - from.x
        val dy = to.y - from.y
        val len = hypot(dx, dy)
        if (len < 1e-3f) return null
        return Point2f(dx / len, dy / len)
    }

    private fun isValidConvexQuad(q: List<Point2f>): Boolean {
        if (q.size != 4 || q.any { !it.x.isFinite() || !it.y.isFinite() }) return false
        val edges = List(4) { i -> hypot(q[i].x - q[(i + 1) % 4].x, q[i].y - q[(i + 1) % 4].y) }
        val span = edges.maxOrNull()!!
        if (span < 0.02f || edges.minOrNull()!! < span * 0.02f) return false
        if (min(edges[0], edges[2]) < max(edges[0], edges[2]) * 0.16f) return false
        var sign = 0f
        var signedArea2 = 0f
        for (i in 0..3) {
            val a = q[i]
            val b = q[(i + 1) % 4]
            val c = q[(i + 2) % 4]
            val cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)
            if (abs(cross) < span * span * 1e-4f) return false
            signedArea2 += a.x * b.y - b.x * a.y
            if (sign == 0f) sign = cross else if (sign * cross < 0f) return false
        }
        return abs(signedArea2) >= span * span * 0.02f
    }

    private fun computeHomographyArrays(quad: List<Point2f>): Pair<DoubleArray, DoubleArray>? {
        val unitSrc = MatOfPoint2f(
            Point(0.0, 0.0),
            Point(1.0, 0.0),
            Point(1.0, 1.0),
            Point(0.0, 1.0),
        )
        val screenDst = MatOfPoint2f(
            Point(quad[0].x.toDouble(), quad[0].y.toDouble()),
            Point(quad[1].x.toDouble(), quad[1].y.toDouble()),
            Point(quad[2].x.toDouble(), quad[2].y.toDouble()),
            Point(quad[3].x.toDouble(), quad[3].y.toDouble()),
        )
        var h: Mat? = null
        var hInv: Mat? = null
        return try {
            h = Calib3d.findHomography(unitSrc, screenDst)
            if (h == null || h.empty()) return null
            hInv = Mat()
            val det = Core.invert(h, hInv)
            if (det == 0.0 || hInv.empty()) return null
            val fwd = DoubleArray(9)
            val inv = DoubleArray(9)
            h.get(0, 0, fwd)
            hInv.get(0, 0, inv)
            Pair(fwd, inv)
        } catch (_: Throwable) {
            null
        } finally {
            h?.release()
            hInv?.release()
            unitSrc.release()
            screenDst.release()
        }
    }

    private fun recomputeFromCorners(quad: List<Point2f>) {
        val pair = computeHomographyArrays(quad) ?: return
        transform = pair
        estimatedTiltDeg = estimateCameraTiltDeg(quad)
    }

    /**
     * Estimates camera viewing elevation angle (90° = straight overhead)
     * from perspective trapezoid foreshortening of the printed keyboard rectangle.
     */
    private fun estimateCameraTiltDeg(q: List<Point2f>): Float {
        if (q.size != 4) return 75f
        val topX = (q[1].x - q[0].x) * frameAspect
        val topY = q[1].y - q[0].y
        val bottomX = (q[2].x - q[3].x) * frameAspect
        val bottomY = q[2].y - q[3].y
        val widthX = (topX + bottomX) * 0.5f
        val widthY = (topY + bottomY) * 0.5f
        val depthX = (q[3].x + q[2].x - q[0].x - q[1].x) * 0.5f * frameAspect
        val depthY = (q[3].y + q[2].y - q[0].y - q[1].y) * 0.5f
        val width = hypot(widthX, widthY).coerceAtLeast(1e-3f)
        val height = abs(widthX * depthY - widthY * depthX) / width
        val expectedDepthToWidth = 150f / if (profileKeyboardSize == 88) 1222f else 846f
        val relativeDepth = height / width / expectedDepthToWidth
        val topWidth = hypot(topX, topY)
        val bottomWidth = hypot(bottomX, bottomY)
        if (relativeDepth >= 0.90f && min(topWidth, bottomWidth) >= 0.97f * max(topWidth, bottomWidth)) {
            return 90f
        }
        return Math.toDegrees(asin(relativeDepth.coerceIn(0f, 1f)).toDouble()).toFloat()
    }

    private fun projectWithH(m: DoubleArray, x: Float, y: Float): Point2f? {
        val dx = x.toDouble()
        val dy = y.toDouble()
        val denom = m[6] * dx + m[7] * dy + m[8]
        if (abs(denom) < 1e-9) return null
        val px = (m[0] * dx + m[1] * dy + m[2]) / denom
        val py = (m[3] * dx + m[4] * dy + m[5]) / denom
        if (!px.isFinite() || !py.isFinite()) return null
        return Point2f(px.toFloat(), py.toFloat())
    }

    fun projectFingertip(x: Float, y: Float, distalLength: Float): FingertipProjection? {
        val (forward, inverse) = transform ?: return null
        val raw = projectWithH(inverse, x, y) ?: return null
        val u = raw.x.coerceIn(0f, 1f)
        val v = raw.y.coerceIn(0f, 1f)
        val center = projectWithH(forward, u, v) ?: return null
        val toward = projectWithH(forward, u, v + 0.01f) ?: return null
        val across = projectWithH(forward, u + 0.01f, v) ?: return null
        val front = projectWithH(forward, u, 1f) ?: return null
        val frontInside = projectWithH(forward, u, 0.99f) ?: return null
        val back = projectWithH(forward, u, 0f) ?: return null
        val backInside = projectWithH(forward, u, 0.01f) ?: return null
        val dx = toward.x - center.x
        val dy = toward.y - center.y
        val along = hypot(dx, dy)
        val frontScale = hypot(front.x - frontInside.x, front.y - frontInside.y)
        val backScale = hypot(back.x - backInside.x, back.y - backInside.y)
        val nearScale = max(frontScale, backScale)
        val verticalScale = (along / nearScale.coerceAtLeast(1e-8f)).coerceIn(0.35f, 1f)
        val shallow = if (nearScale > 1.02f * min(frontScale, backScale)) {
            ((65f - estimatedTiltDeg) / 40f).coerceIn(0f, 1f)
        } else {
            0f
        }
        val side = hypot(across.x - center.x, across.y - center.y)
        val inset = minOf(0.012f, distalLength * 0.20f * shallow, along * 6f, side * 3f)
        val direction = if (backScale > frontScale * 1.02f) -1f else 1f
        val delta = direction * inset / along.coerceAtLeast(1e-8f)
        val contact = projectWithH(inverse, x + dx * delta, y + dy * delta) ?: return null
        return FingertipProjection(contact.x, contact.y, verticalScale, direction)
    }
}
