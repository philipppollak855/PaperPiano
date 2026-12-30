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
    val timestampMs: Long,
)

/**
 * Modul C: MediaPipe HandLandmarker (tasks-vision:1.5.0)
 * - LIVE_STREAM-Modus (numHands = 2) mit GPU-Delegate und automatischem CPU-Fallback
 * - Extrahiert die 10 Fingerspitzen (Landmarks 4, 8, 12, 16, 20)
 */
class HandTracker(
    context: Context,
    private val onFingertips: (List<FingertipPoint>) -> Unit,
) {
    private val tipIndices = intArrayOf(4, 8, 12, 16, 20)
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
                .setMinHandDetectionConfidence(0.45f)
                .setMinTrackingConfidence(0.45f)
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
                if (landmarkIndex < handLandmarks.size) {
                    val lm = handLandmarks[landmarkIndex]
                    tips.add(
                        FingertipPoint(
                            fingerId = handIdx * 5 + localIdx,
                            xNorm = lm.x(),
                            yNorm = lm.y(),
                            zDepth = lm.z(),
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
