package com.example.paperpiano.vision

import android.content.Context
import android.graphics.Bitmap
import android.os.SystemClock
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.core.Delegate
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.handlandmarker.HandLandmarker
import com.google.mediapipe.tasks.vision.handlandmarker.HandLandmarkerResult
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.hypot

data class FingertipPoint(
    val fingerId: Int, // Stable ID: 0..4 = Left hand (Thumb..Pinky), 5..9 = Right hand (Thumb..Pinky)
    val xNorm: Float,
    val yNorm: Float,
    val zDepth: Float,
    val knuckleDip: Float = 0f, // Hand-scale-normalized downward press metric
    val shadowContact: Float = 0f, // 0..1 visual shadow-convergence score measured on paper
    val timestampMs: Long,
)

/**
 * Modul C: Absturzsicherer & präziser MediaPipe HandLandmarker
 * - Strikte monotone Timestamps (SystemClock.uptimeMillis) + In-Flight-Frame-Gate (kein Queue-Stau/OOM)
 * - ErrorListener mit automatischem CPU-Fallback bei GPU-Delegate-Fehlern
 * - Handgrößen-normierte Druck-/Beugungsberechnung (unabhängig von Kamera-Höhe und Papiergröße!)
 * - Fingerkuppen-Zentrierung (88% Tip + 12% DIP statt äußerer Fingernagel-Kante)
 */
class HandTracker(
    context: Context,
    private val onFingertips: (List<FingertipPoint>) -> Unit,
) {
    private val appContext = context.applicationContext
    private val tipIndices = intArrayOf(4, 8, 12, 16, 20)
    private val dipIndices = intArrayOf(3, 7, 11, 15, 19)
    private val pipIndices = intArrayOf(2, 6, 10, 14, 18)
    private val mcpIndices = intArrayOf(1, 5, 9, 13, 17)

    private val lock = Any()
    @Volatile
    private var landmarker: HandLandmarker? = null
    @Volatile
    private var isClosed: Boolean = false
    @Volatile
    private var usingGpu: Boolean = false

    private val inFlight = AtomicBoolean(false)
    @Volatile
    private var lastSentTimestampMs: Long = 0L

    init {
        val gpu = createLandmarker(Delegate.GPU)
        if (gpu != null) {
            landmarker = gpu
            usingGpu = true
        } else {
            landmarker = createLandmarker(Delegate.CPU)
            usingGpu = false
        }
    }

    private fun createLandmarker(delegate: Delegate): HandLandmarker? {
        return try {
            val baseOptions = BaseOptions.builder()
                .setModelAssetPath("hand_landmarker.task")
                .setDelegate(delegate)
                .build()

            val options = HandLandmarker.HandLandmarkerOptions.builder()
                .setBaseOptions(baseOptions)
                .setRunningMode(RunningMode.LIVE_STREAM)
                .setNumHands(2)
                .setMinHandDetectionConfidence(0.36f)
                .setMinHandPresenceConfidence(0.36f)
                .setMinTrackingConfidence(0.36f)
                .setResultListener { result, _ ->
                    inFlight.set(false)
                    try {
                        handleResult(result)
                    } catch (_: Throwable) {
                        // Never crash on callback errors
                    }
                }
                .setErrorListener { _ ->
                    inFlight.set(false)
                    if (delegate == Delegate.GPU && usingGpu && !isClosed) {
                        fallbackToCpu()
                    }
                }
                .build()

            HandLandmarker.createFromOptions(appContext, options)
        } catch (_: Throwable) {
            null
        }
    }

    private fun fallbackToCpu() {
        synchronized(lock) {
            if (isClosed || !usingGpu) return
            usingGpu = false
            runCatching { landmarker?.close() }
            landmarker = createLandmarker(Delegate.CPU)
        }
    }

    fun detectAsync(bitmap: Bitmap, @Suppress("UNUSED_PARAMETER") wallClockMs: Long) {
        if (isClosed || bitmap.isRecycled) return
        val nowMono = SystemClock.uptimeMillis()

        // Drop frame if MediaPipe is still processing the previous one (with 350ms deadlock guard)
        if (!inFlight.compareAndSet(false, true)) {
            if (nowMono - lastSentTimestampMs < 350L) return
        }

        // MediaPipe LIVE_STREAM requires strictly increasing timestamps!
        val safeTs = if (nowMono > lastSentTimestampMs) nowMono else lastSentTimestampMs + 1L
        lastSentTimestampMs = safeTs

        val activeLandmarker = landmarker
        if (activeLandmarker == null) {
            inFlight.set(false)
            return
        }

        try {
            val mpImage = BitmapImageBuilder(bitmap).build()
            activeLandmarker.detectAsync(mpImage, safeTs)
        } catch (_: Throwable) {
            inFlight.set(false)
            if (usingGpu) fallbackToCpu()
        }
    }

    private fun handleResult(result: HandLandmarkerResult) {
        val tips = ArrayList<FingertipPoint>(10)
        val ts = System.currentTimeMillis()
        val handednessList = result.handedness()
        val usedSlots = HashSet<Int>()

        result.landmarks().forEachIndexed { handIdx, handLandmarks ->
            if (handLandmarks.size < 21) return@forEachIndexed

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

            // Hand size normalization makes finger-press sensitivity invariant to camera height & paper size!
            val wrist = handLandmarks[0]
            val midMcp = handLandmarks[9]
            val handScale = hypot(midMcp.x() - wrist.x(), midMcp.y() - wrist.y()).coerceAtLeast(0.045f)

            tipIndices.forEachIndexed { localIdx, landmarkIndex ->
                val tip = handLandmarks[landmarkIndex]
                val dipJoint = handLandmarks[dipIndices[localIdx]]
                val pipJoint = handLandmarks[pipIndices[localIdx]]
                val mcpJoint = handLandmarks[mcpIndices[localIdx]]

                // Shift 12% inward from fingernail tip toward the actual finger pad contact point
                val padX = tip.x() * 0.88f + dipJoint.x() * 0.12f
                val padY = tip.y() * 0.88f + dipJoint.y() * 0.12f

                // Scale-normalized downward depth (positive when fingertip moves further from camera / onto table)
                val zPush = ((tip.z() - mcpJoint.z()) / handScale).coerceIn(-2.5f, 2.5f)
                // Scale-normalized vertical drop relative to PIP/DIP joints
                val yDrop = (((tip.y() - pipJoint.y()) * 0.60f + (tip.y() - dipJoint.y()) * 0.40f) / handScale)
                    .coerceIn(-2.5f, 2.5f)
                // Curl foreshortening (pressing finger curls tip toward palm/paper)
                val mcpToPip = hypot(pipJoint.x() - mcpJoint.x(), pipJoint.y() - mcpJoint.y()).coerceAtLeast(0.01f)
                val pipToTip = hypot(tip.x() - pipJoint.x(), tip.y() - pipJoint.y())
                val curl = (1f - (pipToTip / mcpToPip)).coerceIn(-0.4f, 0.85f)

                val normalizedDip = zPush * 0.50f + yDrop * 0.35f + curl * 0.25f

                tips.add(
                    FingertipPoint(
                        fingerId = handSlot * 5 + localIdx,
                        xNorm = padX.coerceIn(0f, 1f),
                        yNorm = padY.coerceIn(0f, 1f),
                        zDepth = tip.z(),
                        knuckleDip = normalizedDip,
                        timestampMs = ts,
                    )
                )
            }
        }
        onFingertips(tips)
    }

    fun close() {
        isClosed = true
        synchronized(lock) {
            runCatching { landmarker?.close() }
            landmarker = null
        }
    }
}
