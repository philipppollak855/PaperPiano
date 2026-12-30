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

data class Point2f(val x: Float, val y: Float)

/**
 * Modul B: Kalibrierung & Homography (OpenCV 4.10.0)
 * - Erkennt automatisch 4 ArUco-Marker (DICT_4X4_50, IDs 0..3) an den Ecken des Ausdrucks
 * - Berechnet 3x3 Homography (normierte Klaviatur [0..1] <-> Bildkoordinaten)
 * - Unterstützt manuellen 4-Ecken-Fallback und Lock-Modus ("Position sperren")
 */
class ArucoHomography {
    private val dictionary = Objdetect.getPredefinedDictionary(Objdetect.DICT_4X4_50)
    private val detector = ArucoDetector(dictionary, DetectorParameters())

    var isLocked: Boolean = false
    var corners: List<Point2f> = listOf(
        Point2f(0.085f, 0.25f), // ID 0: Top-Left
        Point2f(0.915f, 0.25f), // ID 1: Top-Right
        Point2f(0.955f, 0.78f), // ID 2: Bottom-Right
        Point2f(0.045f, 0.78f), // ID 3: Bottom-Left
    )
        private set

    private var hUnitToScreen: Mat? = null
    private var hScreenToUnit: Mat? = null

    init {
        recomputeFromCorners(corners)
    }

    fun updateManualCorners(newCorners: List<Point2f>) {
        if (newCorners.size != 4 || isLocked) return
        corners = newCorners
        recomputeFromCorners(newCorners)
    }

    fun detectAndUpdate(grayMat: Mat, frameWidth: Int, frameHeight: Int): Boolean {
        if (isLocked || frameWidth <= 0 || frameHeight <= 0) return false

        val detectedCorners = ArrayList<Mat>()
        val ids = Mat()
        detector.detectMarkers(grayMat, detectedCorners, ids)

        if (ids.rows() < 4) {
            ids.release()
            detectedCorners.forEach { it.release() }
            return false
        }

        val idToCenter = HashMap<Int, Point2f>()
        for (i in 0 until ids.rows()) {
            val id = ids.get(i, 0)[0].toInt()
            if (id in 0..3) {
                val c = detectedCorners[i]
                var cx = 0.0
                var cy = 0.0
                for (k in 0..3) {
                    val pt = c.get(0, k)
                    cx += pt[0]
                    cy += pt[1]
                }
                idToCenter[id] = Point2f(
                    (cx / 4.0 / frameWidth).toFloat(),
                    (cy / 4.0 / frameHeight).toFloat(),
                )
            }
        }

        ids.release()
        detectedCorners.forEach { it.release() }

        if (idToCenter.size == 4) {
            val ordered = listOf(
                idToCenter[0]!!,
                idToCenter[1]!!,
                idToCenter[2]!!,
                idToCenter[3]!!,
            )
            corners = ordered
            recomputeFromCorners(ordered)
            return true
        }
        return false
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
