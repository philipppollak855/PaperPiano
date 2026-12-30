package com.example.paperpiano.vision

import android.content.Context
import android.graphics.Bitmap
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.core.Delegate
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.handlandmarker.HandLandmarker
import com.google.mediapipe.tasks.vision.handlandmarker.HandLandmarkerResult

data class FingertipPoint(
    val fingerId: Int, // 0..9 across up to 2 hands
    val xNorm: Float,
    val yNorm: Float,
    val zDepth: Float,
    val knuckleDip: Float = 0f, // Relative downward flex of fingertip vs PIP/MCP joint
    val shadowContact: Float = 0f, // 0..1 visual shadow-convergence score measured on paper
    val timestampMs: Long,
)

/**
 * Modul C: MediaPipe HandLandmarker (tasks-vision:1.5.0)
 * - LIVE_STREAM-Modus (numHands = 2) mit GPU-Delegate und automatischem CPU-Fallback
 * - Extrahiert die 10 Fingerspitzen (4, 8, 12, 16, 20) inkl. relativer Gelenk-Absenkung
 */
class HandTracker(
    context: Context,
    private val onFingertips: (List<FingertipPoint>) -> Unit,
) {
    private val tipIndices = intArrayOf(4, 8, 12, 16, 20)
    private val jointIndices = intArrayOf(2, 6, 10, 14, 18) // Thumb MCP + PIP joints
    private var landmarker: HandLandmarker? = null

    init {
        landmarker = createLandmarker(context, Delegate.GPU)
            ?: createLandmarker(context, Delegate.CPU)
    }

    private fun createLandmarker(context: Context, delegate: Delegate): HandLandmarker? {
        return try {
            val baseOptions = BaseOptions.builder()
                .setModelAssetPath("hand_landmarker.task")
                .setDelegate(delegate)
                .build()

            val options = HandLandmarker.HandLandmarkerOptions.builder()
                .setBaseOptions(baseOptions)
                .setRunningMode(RunningMode.LIVE_STREAM)
                .setNumHands(2)
                .setMinHandDetectionConfidence(0.50f)
                .setMinTrackingConfidence(0.50f)
                .setResultListener { result, _ -> handleResult(result) }
                .build()

            HandLandmarker.createFromOptions(context, options)
        } catch (_: Throwable) {
            null
        }
    }

    fun detectAsync(bitmap: Bitmap, timestampMs: Long) {
        val mpImage = BitmapImageBuilder(bitmap).build()
        landmarker?.detectAsync(mpImage, timestampMs)
    }

    private fun handleResult(result: HandLandmarkerResult) {
        val tips = ArrayList<FingertipPoint>(10)
        val ts = result.timestampMs()
        result.landmarks().forEachIndexed { handIdx, handLandmarks ->
            tipIndices.forEachIndexed { localIdx, landmarkIndex ->
                val jointIndex = jointIndices[localIdx]
                if (landmarkIndex < handLandmarks.size && jointIndex < handLandmarks.size) {
                    val tip = handLandmarks[landmarkIndex]
                    val joint = handLandmarks[jointIndex]
                    // Positive knuckleDip when fingertip moves downward/closer to paper relative to its joint
                    val dip = (tip.y() - joint.y()) * 0.75f + (tip.z() - joint.z()) * 1.25f
                    tips.add(
                        FingertipPoint(
                            fingerId = handIdx * 5 + localIdx,
                            xNorm = tip.x(),
                            yNorm = tip.y(),
                            zDepth = tip.z(),
                            knuckleDip = dip,
                            timestampMs = ts,
                        )
                    )
                }
            }
        }
        onFingertips(tips)
    }

    fun close() {
        landmarker?.close()
        landmarker = null
    }
}
