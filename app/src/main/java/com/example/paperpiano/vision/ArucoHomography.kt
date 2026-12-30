package com.example.paperpiano.vision

import org.opencv.calib3d.Calib3d
import org.opencv.core.Core
import org.opencv.core.Mat
import org.opencv.core.MatOfPoint2f
import org.opencv.core.Point
import org.opencv.objdetect.ArucoDetector
import org.opencv.objdetect.DetectorParameters
import org.opencv.objdetect.Objdetect
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

data class Point2f(val x: Float, val y: Float)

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
 *    61-Tasten-Geometrie für millimetergenaue horizontale Ausrichtung jeder einzelnen Taste.
 * 4) Thread-Sicherheit: Speichert die 3x3-Homography als unveränderliches @Volatile DoubleArray(9) —
 *    kein nativer OpenCV-Mat-Konflikt (kein SIGSEGV!) zwischen Kamera-Thread und MediaPipe-Thread!
 */
class ArucoHomography {
    private val dictionary = Objdetect.getPredefinedDictionary(Objdetect.DICT_4X4_50)
    private val detector = ArucoDetector(dictionary, createTunedParameters())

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
    private var hUnitToScreen: DoubleArray? = null

    @Volatile
    private var hScreenToUnit: DoubleArray? = null

    private data class TrackedMarker(
        val innerEdgeCorner: Point2f,
        val localInwardDir: Point2f,
        val localWidth: Float,
        val lastSeenMs: Long,
    )

    private val trackedMarkers = arrayOfNulls<TrackedMarker>(4)

    // Smoothed sub-key alignment from black-key column line correlation
    private var smoothKeyShiftU: Float = 0f
    private var smoothKeyScaleU: Float = 1f

    // Hysteresis + cooldown for one-shot full-pipeline bitmap flip requests
    private var pendingFlipX: Boolean = false
    private var pendingFlipY: Boolean = false
    private var pendingFlipFrames: Int = 0
    private var lastFlipRequestMs: Long = 0L

    // Precomputed 288-bin ideal black-key darkness mask (8 bins per white key, exact piano offsets)
    private val idealBlackKeyMask: FloatArray = buildIdealBlackKeyProfile(KEY_PROFILE_BINS)

    companion object {
        private const val MARKER_TO_KB_GAP_RATIO = 0.146f
        private const val MARKER_MEMORY_MS = 20_000L
        private const val FLIP_COOLDOWN_MS = 1_200L
        private const val KEY_PROFILE_BINS = 288
    }

    init {
        recomputeFromCorners(corners)
    }

    private fun createTunedParameters(): DetectorParameters {
        return DetectorParameters().apply {
            set_minMarkerPerimeterRate(0.008)
            set_maxMarkerPerimeterRate(4.0)
            set_adaptiveThreshWinSizeMin(3)
            set_adaptiveThreshWinSizeMax(27)
            set_adaptiveThreshWinSizeStep(6)
            set_adaptiveThreshConstant(7.0)
            set_polygonalApproxAccuracyRate(0.05)
            set_minCornerDistanceRate(0.02)
            set_minDistanceToBorder(1)
            set_errorCorrectionRate(0.8)
            set_cornerRefinementMethod(Objdetect.CORNER_REFINE_SUBPIX)
            set_cornerRefinementWinSize(5)
            set_cornerRefinementMaxIterations(30)
        }
    }

    fun resetMemory() {
        for (i in 0..3) {
            trackedMarkers[i] = null
        }
        smoothKeyShiftU = 0f
        smoothKeyScaleU = 1f
        linesLocked = false
        pendingFlipX = false
        pendingFlipY = false
        pendingFlipFrames = 0
    }

    fun updateManualCorners(newCorners: List<Point2f>) {
        if (newCorners.size != 4 || isLocked) return
        corners = newCorners
        linesLocked = false
        recomputeFromCorners(newCorners)
    }

    fun detectAndUpdate(grayMat: Mat, frameWidth: Int, frameHeight: Int): ArucoUpdateResult {
        if (frameWidth <= 0 || frameHeight <= 0 || grayMat.empty()) {
            return ArucoUpdateResult(false, emptySet(), 0, linesLocked)
        }

        val detectedCorners = ArrayList<Mat>()
        val ids = Mat()
        try {
            detector.detectMarkers(grayMat, detectedCorners, ids)
        } catch (_: Throwable) {
            ids.release()
            detectedCorners.forEach { it.release() }
            return ArucoUpdateResult(false, emptySet(), 0, linesLocked)
        }

        val nowMs = System.currentTimeMillis()
        val visibleIds = HashSet<Int>()

        for (i in 0 until ids.rows()) {
            val id = ids.get(i, 0)[0].toInt()
            if (id !in 0..3) continue

            val c = detectedCorners[i]
            val tl = Point2f((c.get(0, 0)[0] / frameWidth).toFloat(), (c.get(0, 0)[1] / frameHeight).toFloat())
            val tr = Point2f((c.get(0, 1)[0] / frameWidth).toFloat(), (c.get(0, 1)[1] / frameHeight).toFloat())
            val br = Point2f((c.get(0, 2)[0] / frameWidth).toFloat(), (c.get(0, 2)[1] / frameHeight).toFloat())
            val bl = Point2f((c.get(0, 3)[0] / frameWidth).toFloat(), (c.get(0, 3)[1] / frameHeight).toFloat())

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
            trackedMarkers[id] = if (prev == null) {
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

        ids.release()
        detectedCorners.forEach { it.release() }

        if (isLocked || visibleIds.isEmpty()) {
            val activeMemory = (0..3).count {
                val m = trackedMarkers[it]
                m != null && nowMs - m.lastSeenMs <= MARKER_MEMORY_MS
            }
            return ArucoUpdateResult(false, visibleIds, activeMemory, linesLocked)
        }

        val active = arrayOfNulls<TrackedMarker>(4)
        var validCount = 0
        for (i in 0..3) {
            val m = trackedMarkers[i]
            if (m != null && (i in visibleIds || nowMs - m.lastSeenMs <= MARKER_MEMORY_MS)) {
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

        if (validCount == 3) {
            val missing = (0..3).first { resolved[it] == null }
            val adj1 = resolved[(missing + 1) % 4]!!
            val opp = resolved[(missing + 2) % 4]!!
            val adj2 = resolved[(missing + 3) % 4]!!
            resolved[missing] = Point2f(
                (adj1.x + adj2.x - opp.x).coerceIn(0.005f, 0.995f),
                (adj1.y + adj2.y - opp.y).coerceIn(0.005f, 0.995f),
            )
            validCount = 4
        }

        if (validCount == 4) {
            val arucoOrdered = listOf(resolved[0]!!, resolved[1]!!, resolved[2]!!, resolved[3]!!)
            if (isValidConvexQuad(arucoOrdered)) {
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
                    corners = arucoOrdered
                    recomputeFromCorners(arucoOrdered)
                    return ArucoUpdateResult(
                        updated = true,
                        visibleMarkerIds = visibleIds,
                        trackedCount = 4,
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
                linesLocked = measuredLinesOk
                corners = finalQuad
                recomputeFromCorners(finalQuad)
                return ArucoUpdateResult(true, visibleIds, 4, measuredLinesOk, estimatedTiltDeg, false, false)
            }
        }

        return ArucoUpdateResult(false, visibleIds, validCount, linesLocked, estimatedTiltDeg)
    }

    // ── PRINTED LINE MEASUREMENT (4 Border Lines + 25 Black-Key Column Lines) ──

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
        val searchHoriz = (min(w, h) * 0.022f).roundToInt().coerceIn(7, 18)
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

        // Step 3: Measure the 25 printed black-key column lines across v = 0.16..0.42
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
                    borderOk = true
                }
            }
        }

        return Pair(refinedQuad, borderOk)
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
     * Measures the printed 25 black-key vertical columns in the upper keyboard zone (v = 0.16..0.40)
     * and cross-correlates with the exact 61-key piano pattern to lock key borders dead-center.
     */
    private fun measureBlackKeyColumnAlignment(
        gray: ByteArray,
        w: Int,
        h: Int,
        hMat: DoubleArray,
    ): Pair<Float, Float>? {
        val bins = KEY_PROFILE_BINS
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

    private fun buildIdealBlackKeyProfile(bins: Int): FloatArray {
        val blackSemitones = setOf(1, 3, 6, 8, 10)
        val blackOffsets = mapOf(1 to -0.05f, 3 to 0.05f, 6 to -0.07f, 8 to 0.0f, 10 to 0.07f)
        val whiteStep = 1f / 36f
        val blackHalf = (whiteStep * 0.60f) / 2f
        val ranges = ArrayList<Pair<Float, Float>>(25)
        var whiteIdx = 0
        for (midi in 36..96) {
            val semi = midi % 12
            if (semi !in blackSemitones) {
                whiteIdx++
            } else {
                val center = whiteIdx * whiteStep + (blackOffsets[semi] ?: 0f) * whiteStep
                ranges.add(Pair(center - blackHalf, center + blackHalf))
            }
        }
        val arr = FloatArray(bins)
        var sum = 0f
        for (i in 0 until bins) {
            val u = (i + 0.5f) / bins.toFloat()
            val hit = ranges.any { u in it.first..it.second }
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
        if (q.size != 4) return false
        var sign = 0f
        for (i in 0..3) {
            val a = q[i]
            val b = q[(i + 1) % 4]
            val c = q[(i + 2) % 4]
            val cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)
            if (abs(cross) < 1e-5f) return false
            if (sign == 0f) sign = cross else if (sign * cross < 0f) return false
        }
        return true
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
        hUnitToScreen = pair.first
        hScreenToUnit = pair.second
        estimatedTiltDeg = estimateCameraTiltDeg(quad)
    }

    /**
     * Estimates camera viewing elevation angle (25° = low oblique angle, 90° = straight overhead)
     * from perspective trapezoid foreshortening of the printed keyboard rectangle.
     */
    private fun estimateCameraTiltDeg(q: List<Point2f>): Float {
        if (q.size != 4) return 75f
        val topW = hypot(q[1].x - q[0].x, q[1].y - q[0].y).coerceAtLeast(1e-3f)
        val botW = hypot(q[2].x - q[3].x, q[2].y - q[3].y).coerceAtLeast(1e-3f)
        val avgH = (hypot(q[3].x - q[0].x, q[3].y - q[0].y) + hypot(q[2].x - q[1].x, q[2].y - q[1].y)) * 0.5f
        val avgW = (topW + botW) * 0.5f
        // Taper ratio < 1.0 indicates tilted perspective (further edge looks narrower)
        val taper = min(topW, botW) / max(topW, botW)
        // Standard 61-key aspect height/width is ~0.18..0.32; strong vertical compression also indicates low angle
        val aspectTilt = (avgH / avgW.coerceAtLeast(1e-3f) / 0.28f).coerceIn(0.35f, 1.0f)
        val taperTilt = ((taper - 0.58f) / 0.40f).coerceIn(0f, 1f)
        val combined = (taperTilt * 0.65f + aspectTilt * 0.35f).coerceIn(0f, 1f)
        return 25f + combined * 65f // 25° (low oblique) .. 90° (straight top-down)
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

    /** Lock-free, thread-safe projection from normalized camera coords (0..1) into keyboard space (u, v in 0..1). */
    fun screenToKeyboard(xNorm: Float, yNorm: Float): Point2f? {
        val inv = hScreenToUnit ?: return null
        return projectWithH(inv, xNorm, yNorm)
    }

    /** Lock-free, thread-safe projection from keyboard space (u, v in 0..1) into normalized camera coords (0..1). */
    fun keyboardToScreen(u: Float, v: Float): Point2f? {
        val fwd = hUnitToScreen ?: return null
        return projectWithH(fwd, u, v)
    }
}
