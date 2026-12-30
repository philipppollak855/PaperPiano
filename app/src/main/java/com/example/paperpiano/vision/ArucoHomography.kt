package com.example.paperpiano.vision

import org.opencv.calib3d.Calib3d
import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.MatOfPoint2f
import org.opencv.core.Point
import org.opencv.objdetect.ArucoDetector
import org.opencv.objdetect.DetectorParameters
import org.opencv.objdetect.Objdetect
import kotlin.math.hypot

data class Point2f(val x: Float, val y: Float)

data class ArucoUpdateResult(
    val updated: Boolean,
    val visibleMarkerIds: Set<Int>,
    val trackedCount: Int,
    val requestFlipX: Boolean = false,
    val requestFlipY: Boolean = false,
)

/**
 * Modul B: Präzise kontinuierliche ArUco-Selbstkalibrierung & 3x3-Homography (OpenCV 4.10.0)
 * - Erkennt die 4 gedruckten ArUco-Marker (DICT_4X4_50, IDs 0..3) auf jedem Maßstab (200..1200 mm)
 * - Nutzt die globale Oberkante (Marker 0 -> Marker 1) und globale Unterkante (Marker 3 -> Marker 2)
 *   zusammen mit der lokalen Marker-Breite für den exakten 3-mm-Spalt bis zur Klaviatur-Ecke
 *   (eliminiert vertikale Kippfehler durch kleine Einzelmarker-Kanten!)
 * - Toleriert temporäre Hand-Verdeckung (20s Marker-Gedächtnis + Parallelogramm-Ergänzung)
 * - Erkennt automatisch, wenn das Analyse-Kamerabild auf dem Kopf steht oder gespiegelt ist,
 *   und löst eine vollständige Bild+Erkennungs-Invertierung mit Cooldown aus
 */
class ArucoHomography {
    private val dictionary = Objdetect.getPredefinedDictionary(Objdetect.DICT_4X4_50)
    private val detector = ArucoDetector(dictionary, createTunedParameters())

    var isLocked: Boolean = false
    var corners: List<Point2f> = listOf(
        Point2f(0.085f, 0.25f), // ID 0: Top-Left
        Point2f(0.915f, 0.25f), // ID 1: Top-Right
        Point2f(0.955f, 0.78f), // ID 2: Bottom-Right
        Point2f(0.045f, 0.78f), // ID 3: Bottom-Left
    )
        private set

    private data class TrackedMarker(
        val innerEdgeCorner: Point2f, // Exact marker corner on the keyboard top/bottom border (3mm outside key edge)
        val localInwardDir: Point2f,  // Fallback unit vector pointing inward from this marker
        val localWidth: Float,        // Local marker horizontal width in normalized camera units
        val lastSeenMs: Long,
    )

    private val trackedMarkers = arrayOfNulls<TrackedMarker>(4)

    // Hysteresis + cooldown for one-shot full-pipeline bitmap flip requests
    private var pendingFlipX: Boolean = false
    private var pendingFlipY: Boolean = false
    private var pendingFlipFrames: Int = 0
    private var lastFlipRequestMs: Long = 0L

    private var hUnitToScreen: Mat? = null
    private var hScreenToUnit: Mat? = null

    companion object {
        // Printed template has an exact 3.0 mm gap between marker inner edge and keyboard left/right border.
        // Marker size is 18 mm (compact) .. 24 mm (846 mm 1:1 grand), so 3 / 20.5 = 0.146 yields <0.5 mm error across all sizes.
        private const val MARKER_TO_KB_GAP_RATIO = 0.146f
        private const val MARKER_MEMORY_MS = 20_000L
        private const val FLIP_COOLDOWN_MS = 1_200L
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
        pendingFlipX = false
        pendingFlipY = false
        pendingFlipFrames = 0
    }

    fun updateManualCorners(newCorners: List<Point2f>) {
        if (newCorners.size != 4 || isLocked) return
        corners = newCorners
        recomputeFromCorners(newCorners)
    }

    /**
     * Continuously detects visible ArUco markers (IDs 0..3), computes exact keyboard corners
     * along the global top/bottom border lines, smooths micro-jitter, and updates the 3x3 Homography.
     */
    fun detectAndUpdate(grayMat: Mat, frameWidth: Int, frameHeight: Int): ArucoUpdateResult {
        if (frameWidth <= 0 || frameHeight <= 0) {
            return ArucoUpdateResult(false, emptySet(), 0)
        }

        val detectedCorners = ArrayList<Mat>()
        val ids = Mat()
        detector.detectMarkers(grayMat, detectedCorners, ids)

        val nowMs = System.currentTimeMillis()
        val visibleIds = HashSet<Int>()

        for (i in 0 until ids.rows()) {
            val id = ids.get(i, 0)[0].toInt()
            if (id !in 0..3) continue

            val c = detectedCorners[i]
            // OpenCV returns marker corners in clockwise canonical order: 0=TL, 1=TR, 2=BR, 3=BL
            val tl = Point2f((c.get(0, 0)[0] / frameWidth).toFloat(), (c.get(0, 0)[1] / frameHeight).toFloat())
            val tr = Point2f((c.get(0, 1)[0] / frameWidth).toFloat(), (c.get(0, 1)[1] / frameHeight).toFloat())
            val br = Point2f((c.get(0, 2)[0] / frameWidth).toFloat(), (c.get(0, 2)[1] / frameHeight).toFloat())
            val bl = Point2f((c.get(0, 3)[0] / frameWidth).toFloat(), (c.get(0, 3)[1] / frameHeight).toFloat())

            // Exact marker corner lying directly on v=0 (top border) or v=1 (bottom border)
            val (innerCorner, rawDir) = when (id) {
                0 -> Pair(tr, Point2f(tr.x - tl.x, tr.y - tl.y)) // Top-Left marker -> TR sits on v=0, inward is TL->TR
                1 -> Pair(tl, Point2f(tl.x - tr.x, tl.y - tr.y)) // Top-Right marker -> TL sits on v=0, inward is TR->TL
                2 -> Pair(bl, Point2f(bl.x - br.x, bl.y - br.y)) // Bottom-Right marker -> BL sits on v=1, inward is BR->BL
                else -> Pair(br, Point2f(br.x - bl.x, br.y - bl.y)) // Bottom-Left marker -> BR sits on v=1, inward is BL->BR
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
                    // Micro-jitter deadzone keeps keys rock-steady when camera is still
                    dist < 0.0012f -> prev.copy(lastSeenMs = nowMs)
                    // Fast camera repositioning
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
                    // Smooth sub-pixel tracking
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
            return ArucoUpdateResult(false, visibleIds, activeMemory)
        }

        // Gather all fresh or recently-remembered markers
        val active = arrayOfNulls<TrackedMarker>(4)
        var validCount = 0
        for (i in 0..3) {
            val m = trackedMarkers[i]
            if (m != null && (i in visibleIds || nowMs - m.lastSeenMs <= MARKER_MEMORY_MS)) {
                active[i] = m
                validCount++
            }
        }

        // Compute exact top/bottom border unit vectors using the FULL width between paired markers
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

        // If 3 out of 4 markers are known, reconstruct the 4th corner geometrically via parallelogram rule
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
            val ordered = listOf(resolved[0]!!, resolved[1]!!, resolved[2]!!, resolved[3]!!)
            if (isValidConvexQuad(ordered)) {
                corners = ordered
                recomputeFromCorners(ordered)

                // Check if the CURRENTLY processed analysis bitmap is upside-down or mirrored.
                // Emit a one-shot flip request after 3 stable frames (with cooldown) so MainActivity flips
                // BOTH PreviewView AND the source bitmap (ArUco + MediaPipe + Shadow + Keys all flip together!).
                val wantFlipX = (ordered[0].x + ordered[3].x) > (ordered[1].x + ordered[2].x)
                val wantFlipY = (ordered[0].y + ordered[1].y) > (ordered[2].y + ordered[3].y)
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
                } else {
                    pendingFlipX = false
                    pendingFlipY = false
                    pendingFlipFrames = 0
                }

                return ArucoUpdateResult(true, visibleIds, 4, reqX, reqY)
            }
        }

        return ArucoUpdateResult(false, visibleIds, validCount)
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
            if (kotlin.math.abs(cross) < 1e-5f) return false
            if (sign == 0f) sign = cross else if (sign * cross < 0f) return false
        }
        return true
    }

    private fun recomputeFromCorners(quad: List<Point2f>) {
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

        val h = Calib3d.findHomography(unitSrc, screenDst)
        if (!h.empty()) {
            val hInv = Mat()
            Core.invert(h, hInv)
            hUnitToScreen?.release()
            hScreenToUnit?.release()
            hUnitToScreen = h
            hScreenToUnit = hInv
        }

        unitSrc.release()
        screenDst.release()
    }

    /** Projects a normalized camera coordinate (x, y in 0..1) into keyboard space (u, v in 0..1). */
    fun screenToKeyboard(xNorm: Float, yNorm: Float): Point2f? {
        val inv = hScreenToUnit ?: return null
        val src = Mat(1, 1, CvType.CV_32FC2)
        src.put(0, 0, xNorm.toDouble(), yNorm.toDouble())
        val dst = Mat()
        Core.perspectiveTransform(src, dst, inv)
        val result = dst.get(0, 0)
        src.release()
        dst.release()
        return Point2f(result[0].toFloat(), result[1].toFloat())
    }
}
