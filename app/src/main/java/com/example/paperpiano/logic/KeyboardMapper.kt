package com.example.paperpiano.logic

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

data class KeySpec(
    val midi: Int,
    val name: String,
    val isBlack: Boolean,
    val u0: Float,
    val u1: Float,
    val v1: Float,
)

data class FingerKeyboardSample(
    val fingerId: Int,
    val u: Float,
    val v: Float,
    val z: Float,
    val knuckleDip: Float = 0f,
    val isolatedDip: Float = knuckleDip,
    val jointBendDeg: Float = 0f,
    val isolatedBendDeg: Float = 0f,
    val shadowContact: Float = 0f, // 0..1 combined reference-diff + directional shadow-gap score
    val timestampMs: Long,
    val verticalScale: Float = 1f,
    val nearEdgeDirection: Float = 1f,
)

sealed interface NoteEvent {
    data class NoteOn(val midi: Int, val velocity: Float) : NoteEvent
    data class NoteOff(val midi: Int) : NoteEvent
}

data class FrameProcessResult(
    val events: List<NoteEvent>,
    val consumedMicTap: Boolean,
    val pressScores: Map<Int, Float>,
    val pressedFingerIds: Set<Int>,
)

/**
 * Adaptive One-Euro low-pass filter: rock-solid at rest, near-zero latency (<10ms) on rapid key strikes.
 */
private class OneEuroFilter1D(
    private val minCutoff: Float,
    private val beta: Float,
    private val dCutoff: Float = 1.0f,
) {
    private var initialized = false
    private var xPrev = 0f
    private var dxPrev = 0f

    private fun alpha(cutoff: Float, dt: Float): Float {
        val tau = 1f / (2f * PI.toFloat() * cutoff.coerceAtLeast(0.05f))
        return 1f / (1f + tau / dt.coerceAtLeast(0.004f))
    }

    fun filter(x: Float, dtSec: Float): Float {
        if (!initialized) {
            initialized = true
            xPrev = x
            dxPrev = 0f
            return x
        }
        val dt = dtSec.coerceIn(0.004f, 0.25f)
        val dx = (x - xPrev) / dt
        val aD = alpha(dCutoff, dt)
        val dxHat = dxPrev + aD * (dx - dxPrev)
        val cutoff = minCutoff + beta * abs(dxHat)
        val aX = alpha(cutoff, dt)
        val xHat = xPrev + aX * (x - xPrev)
        xPrev = xHat
        dxPrev = dxHat
        return xHat
    }
}

/**
 * Modul B & C: Eigenständige optische Tastenerkennung (funktioniert komplett OHNE Klopfgeräusch!)
 * Kombiniert alle 5 physikalischen Signale zu einem transparenten Live-PressScore (0..1) pro Finger:
 * 1) 2-Sekunden-Papier-Kalibrierung (gelernte Tischoberfläche pro Finger für deine exakte Kamera-Position)
 * 2) Echte 3D-Gelenkwinkel-Änderung (PIP/DIP-Knick in Grad — immun gegen Z-Rauschen & Lichtwechsel)
 * 3) Referenzbild-Differenz + gerichteter Schatten-Spalt (mit optionaler Handy-LED messerscharf)
 * 4) Reibungs-Lock (Finger „klebt“ mit 0 Drift auf Papier) + Hard-Stop-Aufprall + Flachwinkel-Y-Boost
 * 5) Entkoppeltes Mikrofon: rein optionaler Velocity-Booster & Grenzfall-Helfer, niemals Pflicht!
 */
class KeyboardMapper(
    private val debounceMs: Long = 45L,
    private val maxPolyphony: Int = 10,
    keyboardSize: Int = 61,
) {
    private val noteNames = arrayOf("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")
    private val blackSemitones = setOf(1, 3, 6, 8, 10)
    private val blackOffsetBySemitone = mapOf(
        1 to -0.05f, // C#
        3 to 0.05f,  // D#
        6 to -0.07f, // F#
        8 to 0.0f,   // G#
        10 to 0.07f, // A#
    )
    private val blackHeight = 0.62f

    var keyboardSize: Int = if (keyboardSize == 88) 88 else 61
        private set
    var keys: List<KeySpec> = buildKeys(this.keyboardSize)
        private set
    private var keyByMidi: Map<Int, KeySpec> = keys.associateBy { it.midi }
    private var whiteKeys = keys.filter { !it.isBlack }
    private var blackKeys = keys.filter { it.isBlack }

    fun switchKeyboardSize(size: Int): List<NoteEvent> {
        if ((size != 61 && size != 88) || keyboardSize == size) return emptyList()
        val released = resetAllActive()
        val layout = buildKeys(size)
        keys = layout
        keyByMidi = layout.associateBy { it.midi }
        whiteKeys = layout.filterNot { it.isBlack }
        blackKeys = layout.filter { it.isBlack }
        keyboardSize = size
        return released
    }

    private data class PaperTouchCalibration(
        val touchDip: Float,
        val touchBendDeg: Float,
        val touchShadow: Float,
    )

    private val calibratedByFinger = HashMap<Int, PaperTouchCalibration>()
    private var globalCalibration: PaperTouchCalibration? = null

    @Volatile
    var isPaperCalibrated: Boolean = false
        private set

    @Volatile
    var cameraTiltDeg: Float = 75f

    @Volatile
    var sensitivity: Float = 0.55f

    @Volatile
    var micTriggerEnabled: Boolean = true

    private data class FingerState(
        val uFilter: OneEuroFilter1D,
        val vFilter: OneEuroFilter1D,
        val rawDipFilter: OneEuroFilter1D,
        val isoDipFilter: OneEuroFilter1D,
        val bendFilter: OneEuroFilter1D,
        var smoothU: Float,
        var smoothV: Float,
        var smoothRawDip: Float,
        var smoothIsoDip: Float,
        var smoothBendDeg: Float,
        var baselineRawDip: Float,
        var baselineIsoDip: Float,
        var baselineBendDeg: Float,
        var lastRawDip: Float,
        var lastIsoDip: Float,
        var lastBendDeg: Float,
        var lastRawVel: Float,
        var lastIsoVel: Float,
        var recentPeakDownVel: Float,
        var recentPeakDownMs: Long,
        var recentMoveSpeed: Float,
        var frictionPinFrames: Int,
        var hardStopScore: Float,
        var hardStopTimeMs: Long,
        var smoothShadow: Float,
        var baselineShadow: Float,
        var lastU: Float,
        var lastV: Float,
        var lastTimeMs: Long,
        var activeMidi: Int?,
        var lastTriggerMs: Long,
        var holdStartMs: Long,
        var pressScoreAnchor: Float,
        var pressShadowAnchor: Float,
        var pressDipAnchor: Float,
        var releaseGraceFrames: Int,
        var missingSinceMs: Long,
    )

    private val states = HashMap<Int, FingerState>()
    private val heldFingersByMidi = HashMap<Int, MutableSet<Int>>()

    companion object {
        private const val KEY_EDGE_HYSTERESIS_U = 0.0065f
        private const val KEY_EDGE_HYSTERESIS_V = 0.045f
        private const val MIN_NOTE_HOLD_MS = 38L
        private const val MISSING_FINGER_GRACE_MS = 120L
        private const val RELEASE_CONFIRM_FRAMES = 2
        private const val HARD_STOP_SYNC_WINDOW_MS = 45L
    }

    fun midiToName(midi: Int): String = "${noteNames[midi % 12]}${(midi / 12) - 1}"

    /** Learns exact per-finger touch geometry from a 2-second resting-on-paper calibration capture. */
    fun applyPaperCalibration(samples: List<FingerKeyboardSample>): Boolean {
        if (samples.size < 8) return false
        calibratedByFinger.clear()

        val grouped = samples.groupBy { it.fingerId }
        val allDips = ArrayList<Float>(samples.size)
        val allBends = ArrayList<Float>(samples.size)
        val allShadows = ArrayList<Float>(samples.size)

        for ((fid, list) in grouped) {
            if (list.size < 3) continue
            val medDip = median(list.map { it.isolatedDip })
            val medBend = median(list.map { it.jointBendDeg })
            val medShadow = median(list.map { it.shadowContact })
            calibratedByFinger[fid] = PaperTouchCalibration(medDip, medBend, medShadow)
            allDips.add(medDip)
            allBends.add(medBend)
            allShadows.add(medShadow)
        }
        if (allDips.isEmpty()) return false
        globalCalibration = PaperTouchCalibration(
            touchDip = median(allDips),
            touchBendDeg = median(allBends),
            touchShadow = median(allShadows),
        )
        isPaperCalibrated = true
        return true
    }

    fun clearPaperCalibration() {
        calibratedByFinger.clear()
        globalCalibration = null
        isPaperCalibrated = false
    }

    private fun median(values: List<Float>): Float {
        val sorted = values.sorted()
        return sorted[sorted.size / 2]
    }

    fun resetAllActive(): List<NoteEvent> {
        val events = ArrayList<NoteEvent>()
        for (midi in heldFingersByMidi.keys.toList()) {
            events.add(NoteEvent.NoteOff(midi))
        }
        heldFingersByMidi.clear()
        states.clear()
        return events
    }

    fun hitTest(u: Float, v: Float): KeySpec? {
        if (!u.isFinite() || !v.isFinite() || u < 0f || u > 1f || v < 0f || v > 1f) return null
        if (v <= blackHeight) {
            for (bk in blackKeys) {
                if (u in bk.u0..bk.u1) return bk
            }
        }
        val idx = (u * whiteKeys.size).toInt().coerceIn(0, whiteKeys.lastIndex)
        return whiteKeys[idx]
    }

    private fun isStillInsideHeldKey(midi: Int, u: Float, v: Float, compression: Float): Boolean {
        val k = keyByMidi[midi] ?: return false
        val edgeHysteresis = KEY_EDGE_HYSTERESIS_U * 36f / whiteKeys.size
        val vHysteresis = KEY_EDGE_HYSTERESIS_V * (1f + compression * 0.65f)
        if (u < -0.02f || u > 1.02f || v < -0.04f || v > 1.06f) return false
        if (k.isBlack) {
            return u in (k.u0 - edgeHysteresis)..(k.u1 + edgeHysteresis) &&
                v <= (k.v1 + vHysteresis)
        }
        val insideWhite = u in (k.u0 - edgeHysteresis)..(k.u1 + edgeHysteresis)
        if (!insideWhite) return false
        if (v < blackHeight - vHysteresis) {
            for (bk in blackKeys) {
                val innerInset = (bk.u1 - bk.u0) * 0.22f
                if (u in (bk.u0 + innerInset)..(bk.u1 - innerInset)) {
                    return false
                }
            }
        }
        return true
    }

    fun processFrame(
        samples: List<FingerKeyboardSample>,
        acousticTapStrength: Float,
        acousticTapTimestampMs: Long = 0L,
    ): FrameProcessResult {
        val events = ArrayList<NoteEvent>()
        val pressScores = HashMap<Int, Float>(samples.size)
        val seen = HashSet<Int>()
        var consumedMicTap = false
        val frameNowMs = samples.maxOfOrNull { it.timestampMs } ?: System.currentTimeMillis()
        val tapTs = if (acousticTapTimestampMs > 0L) acousticTapTimestampMs else frameNowMs

        val s = sensitivity.coerceIn(0.1f, 1.0f)
        // Low-angle boost: 0.0 when straight overhead (85-90°), up to 1.0 when tilted low (25-45°)
        val lowAngleFactor = ((72f - cameraTiltDeg) / 42f).coerceIn(0f, 1f)

        val bendDeltaRef = 11.5f - s * 5.2f              // Degrees of PIP/DIP joint articulation
        val shadowTouchRef = 0.44f - s * 0.18f
        val micThreshold = 0.36f - s * 0.18f
        val hasMicTap = micTriggerEnabled && acousticTapStrength >= micThreshold

        data class StrikeCandidate(
            val sample: FingerKeyboardSample,
            val state: FingerState,
            val key: KeySpec,
            val handSlot: Int,
            val pressScore: Float,
            val velocity: Float,
            val hardStopSynced: Boolean,
        )

        val visualCandidates = ArrayList<StrikeCandidate>()
        val micAssistCandidates = ArrayList<StrikeCandidate>()

        for (sample in samples) {
            val compression = (1f - sample.verticalScale.coerceIn(0.35f, 1f)) * lowAngleFactor
            val isoDeltaRef = (0.16f - s * 0.085f) * (1f - 0.18f * compression)
            val minDownVel = (0.95f - s * 0.50f) * (1f - 0.28f * compression)
            val minHardStopDecel = (1.25f - s * 0.65f) * (1f - 0.24f * compression)
            seen.add(sample.fingerId)
            val prev = states[sample.fingerId]

            if (prev == null) {
                val uF = OneEuroFilter1D(minCutoff = 3.2f, beta = 18f)
                val vF = OneEuroFilter1D(minCutoff = 3.2f, beta = 18f)
                val rF = OneEuroFilter1D(minCutoff = 4.5f, beta = 26f)
                val iF = OneEuroFilter1D(minCutoff = 4.5f, beta = 28f)
                val bF = OneEuroFilter1D(minCutoff = 4.0f, beta = 22f)
                uF.filter(sample.u, 0.016f)
                vF.filter(sample.v, 0.016f)
                rF.filter(sample.knuckleDip, 0.016f)
                iF.filter(sample.isolatedDip, 0.016f)
                bF.filter(sample.jointBendDeg, 0.016f)

                states[sample.fingerId] = FingerState(
                    uFilter = uF,
                    vFilter = vF,
                    rawDipFilter = rF,
                    isoDipFilter = iF,
                    bendFilter = bF,
                    smoothU = sample.u,
                    smoothV = sample.v,
                    smoothRawDip = sample.knuckleDip,
                    smoothIsoDip = sample.isolatedDip,
                    smoothBendDeg = sample.jointBendDeg,
                    baselineRawDip = sample.knuckleDip,
                    baselineIsoDip = sample.isolatedDip,
                    baselineBendDeg = sample.jointBendDeg,
                    lastRawDip = sample.knuckleDip,
                    lastIsoDip = sample.isolatedDip,
                    lastBendDeg = sample.jointBendDeg,
                    lastRawVel = 0f,
                    lastIsoVel = 0f,
                    recentPeakDownVel = 0f,
                    recentPeakDownMs = 0L,
                    recentMoveSpeed = 0f,
                    frictionPinFrames = 0,
                    hardStopScore = 0f,
                    hardStopTimeMs = 0L,
                    smoothShadow = sample.shadowContact,
                    baselineShadow = min(sample.shadowContact, 0.28f),
                    lastU = sample.u,
                    lastV = sample.v,
                    lastTimeMs = sample.timestampMs,
                    activeMidi = null,
                    lastTriggerMs = -10_000L,
                    holdStartMs = 0L,
                    pressScoreAnchor = 0f,
                    pressShadowAnchor = 0f,
                    pressDipAnchor = 0f,
                    releaseGraceFrames = 0,
                    missingSinceMs = 0L,
                )
                pressScores[sample.fingerId] = 0f
                continue
            }

            prev.missingSinceMs = 0L
            val dtSec = max(0.008f, (sample.timestampMs - prev.lastTimeMs) / 1000f)

            val nextU = prev.uFilter.filter(sample.u, dtSec)
            val nextV = prev.vFilter.filter(sample.v, dtSec)
            val nextRawDip = prev.rawDipFilter.filter(sample.knuckleDip, dtSec)
            val nextIsoDip = prev.isoDipFilter.filter(sample.isolatedDip, dtSec)
            val nextBendDeg = prev.bendFilter.filter(sample.jointBendDeg, dtSec)
            val nextShadow = prev.smoothShadow * 0.35f + sample.shadowContact * 0.65f

            val rawVel = (nextRawDip - prev.lastRawDip) / dtSec
            val isoVel = (nextIsoDip - prev.lastIsoDip) / dtSec
            val bendVel = abs(nextBendDeg - prev.lastBendDeg) / dtSec
            val vVel = (nextV - prev.lastV) / dtSec
            val lateralSpeed = (abs(nextU - prev.lastU) + abs(nextV - prev.lastV)) / dtSec

            // Track recent movement so Friction-Lock knows when a moving finger suddenly pins onto paper!
            prev.recentMoveSpeed = max(prev.recentMoveSpeed * 0.84f, lateralSpeed)
            if (lateralSpeed < 0.065f) {
                prev.frictionPinFrames = min(12, prev.frictionPinFrames + 1)
            } else {
                prev.frictionPinFrames = 0
            }

            val lowAngleDropVel =
                (vVel * sample.nearEdgeDirection * sample.verticalScale * 1.8f).coerceIn(-2f, 2f) * lowAngleFactor
            val activeDownVel = isoVel * 0.68f + rawVel * 0.22f + lowAngleDropVel * 0.45f
            val activeDecel = (prev.lastIsoVel - isoVel) * 0.72f + (prev.lastRawVel - rawVel) * 0.28f

            if (activeDownVel > prev.recentPeakDownVel || sample.timestampMs - prev.recentPeakDownMs > 55L) {
                if (activeDownVel > 0.22f) {
                    prev.recentPeakDownVel = activeDownVel
                    prev.recentPeakDownMs = sample.timestampMs
                } else if (sample.timestampMs - prev.recentPeakDownMs > 55L) {
                    prev.recentPeakDownVel *= 0.55f
                }
            }

            val hadDownStroke =
                prev.recentPeakDownVel >= minDownVel * 0.65f &&
                (sample.timestampMs - prev.recentPeakDownMs) <= 65L
            val haltedAbruptly = activeDownVel <= prev.recentPeakDownVel * 0.35f &&
                activeDecel >= minHardStopDecel
            if (hadDownStroke && haltedAbruptly) {
                prev.hardStopScore = (prev.recentPeakDownVel * 0.55f + activeDecel * 0.45f)
                prev.hardStopTimeMs = sample.timestampMs
            } else if (sample.timestampMs - prev.hardStopTimeMs > 60L) {
                prev.hardStopScore = 0f
            }

            val isoDelta = nextIsoDip - prev.baselineIsoDip
            val bendDelta = abs(nextBendDeg - prev.baselineBendDeg)
            val shadowDelta = nextShadow - prev.baselineShadow
            val key = hitTest(nextU, nextV)
            val onBlackKey = key?.isBlack == true

            // ── UNIFIED AUTONOMOUS VISUAL PRESS SCORE (0.0 .. 1.5; >= 1.0 triggers SILENTLY!) ──
            val dipTerm = (isoDelta / isoDeltaRef.coerceAtLeast(0.04f)).coerceIn(0f, 1.15f) * 0.42f
            val bendTerm = ((bendDelta / bendDeltaRef.coerceAtLeast(3.5f)) * 0.34f +
                (bendVel / 95f).coerceIn(0f, 0.22f)).coerceIn(0f, 0.48f)

            val shadowTerm = if (onBlackKey) {
                // On black keys, reference-diff still catches contact edges; blend mildly so black keys stay crisp
                (nextShadow / (shadowTouchRef * 1.1f).coerceAtLeast(0.15f)).coerceIn(0f, 0.65f) * 0.35f
            } else {
                val absSh = (nextShadow / shadowTouchRef.coerceAtLeast(0.15f)).coerceIn(0f, 1.15f)
                val relSh = (shadowDelta / 0.16f).coerceIn(0f, 1.0f)
                (absSh * 0.60f + relSh * 0.40f) * 0.46f
            }

            val hardStopFresh = prev.hardStopScore > 0f && abs(sample.timestampMs - prev.hardStopTimeMs) <= 40L
            val hardStopTerm = if (hardStopFresh) {
                (prev.hardStopScore / (minHardStopDecel * 1.4f)).coerceIn(0.25f, 0.55f)
            } else {
                0f
            }

            // Friction-Lock: finger was moving and suddenly stuck to a single paper coordinate!
            val frictionLockTerm = if (
                prev.frictionPinFrames in 1..6 &&
                prev.recentMoveSpeed > 0.085f &&
                (isoDelta > isoDeltaRef * 0.35f || bendDelta > bendDeltaRef * 0.35f || nextShadow > shadowTouchRef * 0.7f)
            ) {
                0.24f
            } else {
                0f
            }

            // 2-Second Paper Calibration bonus: directly measures match against YOUR learned paper surface!
            val cal = calibratedByFinger[sample.fingerId] ?: globalCalibration
            val calibrationTerm = if (cal != null) {
                val dipMatch = 1f - (abs(nextIsoDip - cal.touchDip) / 0.18f).coerceIn(0f, 1f)
                val bendMatch = 1f - (abs(nextBendDeg - cal.touchBendDeg) / 18f).coerceIn(0f, 1f)
                val shMatch = if (onBlackKey) 0.5f else 1f - (abs(nextShadow - cal.touchShadow) / 0.25f).coerceIn(0f, 1f)
                val closeness = (dipMatch * 0.45f + bendMatch * 0.35f + shMatch * 0.20f)
                // Only add strong surface-match credit if finger moved away from hover toward calibrated paper
                if (closeness > 0.52f && (isoDelta > 0.03f || bendDelta > 3.5f || nextShadow > shadowTouchRef * 0.75f)) {
                    (closeness - 0.50f) * 0.90f
                } else {
                    0f
                }
            } else {
                0f
            }

            val totalPressScore = (dipTerm + bendTerm + shadowTerm + hardStopTerm + frictionLockTerm + calibrationTerm)
                .coerceIn(0f, 1.55f)
            pressScores[sample.fingerId] = totalPressScore.coerceIn(0f, 1f)

            // Adapt hover baselines ONLY when finger is clearly hovering (low press score and not holding a key)
            if (prev.activeMidi == null && totalPressScore < 0.55f) {
                prev.baselineRawDip = prev.baselineRawDip * 0.91f + nextRawDip * 0.09f
                prev.baselineIsoDip = prev.baselineIsoDip * 0.89f + nextIsoDip * 0.11f
                prev.baselineBendDeg = prev.baselineBendDeg * 0.90f + nextBendDeg * 0.10f
                prev.baselineShadow = prev.baselineShadow * 0.89f + min(nextShadow, 0.38f) * 0.11f
            }

            // ── FAST, CRISP HOLD & RELEASE EVALUATION ──
            val prevMidi = prev.activeMidi
            if (prevMidi != null) {
                val heldMs = sample.timestampMs - prev.holdStartMs
                val stayedOnKey = isStillInsideHeldKey(prevMidi, nextU, nextV, compression)

                val releaseScoreThreshold = max(0.46f, min(0.68f, prev.pressScoreAnchor * 0.58f))
                val clearlyLifted = totalPressScore < releaseScoreThreshold
                val fastLiftOff = activeDownVel < -(0.95f - s * 0.50f) * (1.10f + 0.16f * compression)

                if (!stayedOnKey) {
                    releaseFinger(sample.fingerId, prevMidi, events)
                    prev.activeMidi = null
                    prev.releaseGraceFrames = 0
                } else if (heldMs >= MIN_NOTE_HOLD_MS && (clearlyLifted || fastLiftOff)) {
                    prev.releaseGraceFrames++
                    if (fastLiftOff || prev.releaseGraceFrames >= RELEASE_CONFIRM_FRAMES) {
                        releaseFinger(sample.fingerId, prevMidi, events)
                        prev.activeMidi = null
                        prev.releaseGraceFrames = 0
                    }
                } else {
                    prev.releaseGraceFrames = 0
                }
            }

            // ── AUTONOMOUS SILENT STRIKE EVALUATION (NO MIC REQUIRED!) ──
            val elapsed = sample.timestampMs - prev.lastTriggerMs
            if (prev.activeMidi == null && key != null && elapsed >= debounceMs && lateralSpeed < 2.8f) {
                val handSlot = sample.fingerId / 5
                val hardStopSyncedToMic = prev.hardStopScore > 0f &&
                    abs(prev.hardStopTimeMs - tapTs) <= HARD_STOP_SYNC_WINDOW_MS

                val dyn = max(prev.hardStopScore * 0.55f, max(activeDownVel, bendVel * 0.015f)) / (minDownVel * 2.4f)
                val baseVel = min(1f, 0.36f + dyn.coerceIn(0f, 1f) * 0.48f + nextShadow * 0.16f)
                // Optional mic velocity booster (adds expression without ever blocking silent visual triggers!)
                val boostedVel = if (hasMicTap) {
                    min(1f, max(baseVel, 0.42f + acousticTapStrength * 0.58f))
                } else {
                    baseVel
                }

                if (totalPressScore >= 1.0f) {
                    visualCandidates.add(
                        StrikeCandidate(sample, prev, key, handSlot, totalPressScore, boostedVel, hardStopSyncedToMic)
                    )
                } else if (hasMicTap && totalPressScore >= 0.72f) {
                    // Optional gentle assist ONLY for borderline fingers already >= 72% visually pressing!
                    val assistScore = totalPressScore + (if (hardStopSyncedToMic) 0.45f else 0f)
                    micAssistCandidates.add(
                        StrikeCandidate(sample, prev, key, handSlot, assistScore, boostedVel, hardStopSyncedToMic)
                    )
                }
            }

            prev.smoothU = nextU
            prev.smoothV = nextV
            prev.smoothRawDip = nextRawDip
            prev.smoothIsoDip = nextIsoDip
            prev.smoothBendDeg = nextBendDeg
            prev.lastRawDip = nextRawDip
            prev.lastIsoDip = nextIsoDip
            prev.lastBendDeg = nextBendDeg
            prev.lastRawVel = rawVel
            prev.lastIsoVel = isoVel
            prev.smoothShadow = nextShadow
            prev.lastU = nextU
            prev.lastV = nextV
            prev.lastTimeMs = sample.timestampMs
        }

        // Intra-hand dominance filter: prevents a passively co-moving neighbor finger from firing with an active finger
        if (visualCandidates.isNotEmpty()) {
            val byHand = visualCandidates.groupBy { it.handSlot }
            for ((_, handCands) in byHand) {
                val topScore = handCands.maxOf { it.pressScore }
                val winners = handCands.filter { it.pressScore >= topScore * 0.74f }
                for (w in winners) {
                    triggerFinger(
                        w.sample.fingerId,
                        w.key.midi,
                        w.velocity,
                        w.sample.timestampMs,
                        w.pressScore,
                        w.state.smoothShadow,
                        w.state.smoothIsoDip,
                        w.state,
                        events,
                    )
                    w.state.hardStopScore = 0f
                    if (hasMicTap && w.hardStopSynced) {
                        consumedMicTap = true
                    }
                }
            }
        }

        // Borderline mic assist (strictly secondary to visual detection!)
        if (hasMicTap && !consumedMicTap && micAssistCandidates.isNotEmpty()) {
            val remaining = micAssistCandidates.filter { it.state.activeMidi == null }
            if (remaining.isNotEmpty()) {
                val sorted = remaining.sortedByDescending { it.pressScore }
                val top = sorted.first()
                val winners = sorted.filter { cand ->
                    val ratio = if (cand.handSlot == top.handSlot) 0.80f else 0.70f
                    cand.pressScore >= top.pressScore * ratio
                }.take(6)
                for (w in winners) {
                    triggerFinger(
                        w.sample.fingerId,
                        w.key.midi,
                        w.velocity,
                        w.sample.timestampMs,
                        w.pressScore,
                        w.state.smoothShadow,
                        w.state.smoothIsoDip,
                        w.state,
                        events,
                    )
                    w.state.hardStopScore = 0f
                    consumedMicTap = true
                }
            }
        }

        // Clean up fingers that left the camera frame (120ms occlusion grace for held chords)
        val iterator = states.entries.iterator()
        while (iterator.hasNext()) {
            val (id, st) = iterator.next()
            if (id !in seen) {
                if (st.activeMidi != null) {
                    if (st.missingSinceMs == 0L) {
                        st.missingSinceMs = frameNowMs
                    } else if (frameNowMs - st.missingSinceMs >= MISSING_FINGER_GRACE_MS) {
                        releaseFinger(id, st.activeMidi!!, events)
                        iterator.remove()
                    }
                } else {
                    iterator.remove()
                }
            }
        }

        val pressedFingerIds = states.entries.mapNotNullTo(HashSet()) { (id, st) ->
            if (st.activeMidi != null) id else null
        }

        return FrameProcessResult(
            events = events,
            consumedMicTap = consumedMicTap,
            pressScores = pressScores,
            pressedFingerIds = pressedFingerIds,
        )
    }

    private fun triggerFinger(
        fingerId: Int,
        midi: Int,
        velocity: Float,
        timestampMs: Long,
        pressScore: Float,
        shadowLevel: Float,
        dipLevel: Float,
        state: FingerState,
        events: MutableList<NoteEvent>,
    ) {
        val alreadyPlaying = heldFingersByMidi.containsKey(midi)
        if (alreadyPlaying || heldFingersByMidi.size < maxPolyphony) {
            state.activeMidi = midi
            state.lastTriggerMs = timestampMs
            state.holdStartMs = timestampMs
            state.pressScoreAnchor = pressScore
            state.pressShadowAnchor = shadowLevel
            state.pressDipAnchor = dipLevel
            state.releaseGraceFrames = 0
            heldFingersByMidi.getOrPut(midi) { HashSet() }.add(fingerId)
            events.add(NoteEvent.NoteOn(midi, velocity))
        }
    }

    private fun releaseFinger(fingerId: Int, midi: Int, events: MutableList<NoteEvent>) {
        val set = heldFingersByMidi[midi] ?: return
        set.remove(fingerId)
        if (set.isEmpty()) {
            heldFingersByMidi.remove(midi)
            events.add(NoteEvent.NoteOff(midi))
        }
    }

    private fun buildKeys(size: Int): List<KeySpec> {
        val result = ArrayList<KeySpec>(size)
        val whiteStep = if (size == 88) 1f / 52f else 1f / 36f
        val midiRange = if (size == 88) 21..108 else 36..96
        val blackHalf = (whiteStep * 0.60f) / 2f
        var whiteIdx = 0

        for (midi in midiRange) {
            val semi = midi % 12
            val isBlack = semi in blackSemitones
            if (!isBlack) {
                result.add(KeySpec(midi, midiToName(midi), false, whiteIdx * whiteStep, (whiteIdx + 1) * whiteStep, 1f))
                whiteIdx++
            } else {
                val offset = (blackOffsetBySemitone[semi] ?: 0f) * whiteStep
                val center = whiteIdx * whiteStep + offset
                result.add(
                    KeySpec(
                        midi = midi,
                        name = midiToName(midi),
                        isBlack = true,
                        u0 = max(0f, center - blackHalf),
                        u1 = min(1f, center + blackHalf),
                        v1 = blackHeight,
                    )
                )
            }
        }
        return result
    }
}
