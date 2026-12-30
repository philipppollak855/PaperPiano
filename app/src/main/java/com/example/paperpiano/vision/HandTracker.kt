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
    val fingerId: Int, // Stable ID: 0..4 = Left hand (Thumb..Pinky), 5..9 = Right hand (Thumb..Pinky)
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
 * - Stabile Finger-IDs über Handedness (Links = 0..4, Rechts = 5..9), damit gehaltene Akkorde
 *   beim Ein-/Austreten einer zweiten Hand niemals die Finger-Zuordnung vertauschen
 * - Extrahiert die 10 Fingerspitzen (4, 8, 12, 16, 20) inkl. relativer Gelenk-Absenkung
 */
class HandTracker(
    context: Context,
    private val onFingertips: (List<FingertipPoint>) -> Unit,
) {
    private val tipIndices = intArrayOf(4, 8, 12, 16, 20)
    private val dipIndices = intArrayOf(3, 7, 11, 15, 19)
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
                .setMinHandDetectionConfidence(0.48f)
                .setMinTrackingConfidence(0.48f)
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
        val handednessList = result.handedness()
        val usedSlots = HashSet<Int>()

        result.landmarks().forEachIndexed { handIdx, handLandmarks ->
            // Assign stable hand slot (0 = Left, 1 = Right) so holding chords with 2 hands never swaps IDs
            val label = handednessList.getOrNull(handIdx)?.firstOrNull()?.categoryName()
            var handSlot = when {
                label.equals("Left", ignoreCase = true) -> 0
                label.equals("Right", ignoreCase = true) -> 1
                else -> handIdx.coerceIn(0, 1)
            }
            if (handSlot in usedSlots) {
                handSlot = if (handSlot == 0) 1 else 0
            }
            usedSlots.add(handSlot)

            tipIndices.forEachIndexed { localIdx, landmarkIndex ->
                val dipIndex = dipIndices[localIdx]
                val jointIndex = jointIndices[localIdx]
                if (landmarkIndex < handLandmarks.size && jointIndex < handLandmarks.size) {
                    val tip = handLandmarks[landmarkIndex]
                    val dipJoint = handLandmarks[dipIndex]
                    val joint = handLandmarks[jointIndex]
                    // Combine tip-vs-PIP and tip-vs-DIP flexion for crisp press & hold detection
                    val dip = (tip.y() - joint.y()) * 0.65f +
                        (tip.y() - dipJoint.y()) * 0.45f +
                        (tip.z() - joint.z()) * 1.15f
                    tips.add(
                        FingertipPoint(
                            fingerId = handSlot * 5 + localIdx,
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
