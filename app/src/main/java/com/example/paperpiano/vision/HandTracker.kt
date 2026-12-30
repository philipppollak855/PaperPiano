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
import kotlin.math.PI
import kotlin.math.acos
import kotlin.math.hypot
import kotlin.math.sqrt

data class FingertipPoint(
    val fingerId: Int, // Stable ID: 0..4 = Left hand (Thumb..Pinky), 5..9 = Right hand (Thumb..Pinky)
    val xNorm: Float,
    val yNorm: Float,
    val zDepth: Float,
    val knuckleDip: Float = 0f,     // 3D palm-plane + depth press metric (scale-normalized)
    val isolatedDip: Float = 0f,    // Peer-isolated finger press (cancels global hand bob!)
    val jointBendDeg: Float = 0f,   // True 3D PIP/DIP joint articulation angle in degrees (lighting & Z-noise invariant)
    val isolatedBendDeg: Float = 0f,// Peer-isolated joint bend change
    val dipXNorm: Float = xNorm,    // DIP joint X (for directional shadow-gap sampling ahead of fingertip)
    val dipYNorm: Float = yNorm,    // DIP joint Y
    val shadowContact: Float = 0f,  // 0..1 combined reference-diff + zero-gap shadow-contact score
    val pressScore: Float = 0f,     // 0..1 live press meter shown right on each fingertip in HUD
    val isPressed: Boolean = false, // True while this finger is actively holding a key
    val timestampMs: Long,
)

/**
 * Modul C: Ultra-schneller MediaPipe HandLandmarker mit 3D-Handflächen-Referenz & echten 3D-Gelenkwinkeln
 * - Berechnet neben der 3D-Handflächen-Tiefe die echten PIP/DIP-Beugewinkel in Grad (unabhängig von Licht/Z-Rauschen)
 * - Strikte monotone Timestamps + In-Flight-Gate + automatischer CPU-Fallback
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
                .setMinHandDetectionConfidence(0.35f)
                .setMinHandPresenceConfidence(0.35f)
                .setMinTrackingConfidence(0.35f)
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

        if (!inFlight.compareAndSet(false, true)) {
            if (nowMono - lastSentTimestampMs < 300L) return
        }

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

    private fun angleBetweenDeg(
        ax: Float, ay: Float, az: Float,
        bx: Float, by: Float, bz: Float,
    ): Float {
        val la = sqrt(ax * ax + ay * ay + az * az)
        val lb = sqrt(bx * bx + by * by + bz * bz)
        if (la < 1e-4f || lb < 1e-4f) return 0f
        val cosTheta = ((ax * bx + ay * by + az * bz) / (la * lb)).coerceIn(-1f, 1f)
        return (acos(cosTheta) * (180f / PI.toFloat()))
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

            val wrist = handLandmarks[0]
            val idxMcp = handLandmarks[5]
            val midMcp = handLandmarks[9]
            val pkyMcp = handLandmarks[17]
            val handScale = hypot(midMcp.x() - wrist.x(), midMcp.y() - wrist.y()).coerceAtLeast(0.045f)

            // Build 3D Palm Plane normal pointing away from camera toward the paper (+Z hemisphere)
            val v1x = idxMcp.x() - wrist.x()
            val v1y = idxMcp.y() - wrist.y()
            val v1z = idxMcp.z() - wrist.z()
            val v2x = pkyMcp.x() - wrist.x()
            val v2y = pkyMcp.y() - wrist.y()
            val v2z = pkyMcp.z() - wrist.z()

            var nx = v1y * v2z - v1z * v2y
            var ny = v1z * v2x - v1x * v2z
            var nz = v1x * v2y - v1y * v2x
            val nLen = sqrt(nx * nx + ny * ny + nz * nz)
            if (nLen > 1e-4f) {
                nx /= nLen
                ny /= nLen
                nz /= nLen
                if (nz < 0f) {
                    nx = -nx
                    ny = -ny
                    nz = -nz
                }
            } else {
                nx = 0f
                ny = 0f
                nz = 1f
            }

            val rawDips = FloatArray(5)
            val bendDegs = FloatArray(5)
            val padXs = FloatArray(5)
            val padYs = FloatArray(5)
            val dipXs = FloatArray(5)
            val dipYs = FloatArray(5)
            val zDepths = FloatArray(5)

            for (localIdx in 0..4) {
                val tip = handLandmarks[tipIndices[localIdx]]
                val dipJoint = handLandmarks[dipIndices[localIdx]]
                val pipJoint = handLandmarks[pipIndices[localIdx]]
                val mcpJoint = handLandmarks[mcpIndices[localIdx]]

                padXs[localIdx] = (tip.x() * 0.88f + dipJoint.x() * 0.12f).coerceIn(0f, 1f)
                padYs[localIdx] = (tip.y() * 0.88f + dipJoint.y() * 0.12f).coerceIn(0f, 1f)
                dipXs[localIdx] = dipJoint.x().coerceIn(0f, 1f)
                dipYs[localIdx] = dipJoint.y().coerceIn(0f, 1f)
                zDepths[localIdx] = tip.z()

                // True 3D PIP & DIP joint articulation angles (in degrees, 0° = straight, 90° = bent)
                val pipBend = angleBetweenDeg(
                    pipJoint.x() - mcpJoint.x(), pipJoint.y() - mcpJoint.y(), (pipJoint.z() - mcpJoint.z()) * 0.7f,
                    dipJoint.x() - pipJoint.x(), dipJoint.y() - pipJoint.y(), (dipJoint.z() - pipJoint.z()) * 0.7f,
                )
                val dipBend = angleBetweenDeg(
                    dipJoint.x() - pipJoint.x(), dipJoint.y() - pipJoint.y(), (dipJoint.z() - pipJoint.z()) * 0.7f,
                    tip.x() - dipJoint.x(), tip.y() - dipJoint.y(), (tip.z() - dipJoint.z()) * 0.7f,
                )
                bendDegs[localIdx] = (pipBend * 0.60f + dipBend * 0.40f).coerceIn(0f, 140f)

                val dx = tip.x() - mcpJoint.x()
                val dy = tip.y() - mcpJoint.y()
                val dz = tip.z() - mcpJoint.z()
                val planeDip = ((dx * nx + dy * ny + dz * nz) / handScale).coerceIn(-2.5f, 2.5f)
                val zPush = (dz / handScale).coerceIn(-2.5f, 2.5f)
                val yDrop = (((tip.y() - pipJoint.y()) * 0.60f + (tip.y() - dipJoint.y()) * 0.40f) / handScale)
                    .coerceIn(-2.5f, 2.5f)
                val mcpToPip = hypot(pipJoint.x() - mcpJoint.x(), pipJoint.y() - mcpJoint.y()).coerceAtLeast(0.01f)
                val pipToTip = hypot(tip.x() - pipJoint.x(), tip.y() - pipJoint.y())
                val curl = (1f - (pipToTip / mcpToPip)).coerceIn(-0.4f, 0.85f)

                rawDips[localIdx] = planeDip * 0.45f + zPush * 0.25f + yDrop * 0.20f + curl * 0.20f
            }

            val handMedianDip = rawDips.sortedArray()[2]
            val handMedianBend = bendDegs.sortedArray()[2]

            for (localIdx in 0..4) {
                val rawDip = rawDips[localIdx]
                val bend = bendDegs[localIdx]
                tips.add(
                    FingertipPoint(
                        fingerId = handSlot * 5 + localIdx,
                        xNorm = padXs[localIdx],
                        yNorm = padYs[localIdx],
                        zDepth = zDepths[localIdx],
                        knuckleDip = rawDip,
                        isolatedDip = rawDip - handMedianDip * 0.68f,
                        jointBendDeg = bend,
                        isolatedBendDeg = bend - handMedianBend * 0.65f,
                        dipXNorm = dipXs[localIdx],
                        dipYNorm = dipYs[localIdx],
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
