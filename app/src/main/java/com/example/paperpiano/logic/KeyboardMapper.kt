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
    val shadowContact: Float = 0f, // 0..1: 1.0 = zero paper gap between fingertip and cast shadow
    val timestampMs: Long,
)

sealed interface NoteEvent {
    data class NoteOn(val midi: Int, val velocity: Float) : NoteEvent
    data class NoteOff(val midi: Int) : NoteEvent
}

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
 * Modul B & C: Schnelles & mehrfinger-präzises 61-Tasten-Mapping (C2=36..C7=96)
 * 1) One-Euro-Filter: wackelfrei im Ruhezustand, nahezu 0 ms Verzögerung beim Anschlag
 * 2) 3D-Handflächen-Isolation: trennt aktiv gedrückte Finger von mitbewegten Nachbarfingern
 * 3) Hard-Stop-Detektor: erkennt den schlagartigen 1-Frame-Abbrems-Peak beim Tischaufprall
 * 4) Zeitgenaue Mikrofon-Synchronisation (±40 ms): koppelt Tisch-Klopfen exakt an den/die Finger mit Hard-Stop
 * 5) Schatten-Spalt-Kontakt + Intra-Hand-Dominanzfilter: präzise Einzelnoten UND 2–6-stimmige Akkorde
 */
class KeyboardMapper(
    private val debounceMs: Long = 42L,
    private val maxPolyphony: Int = 10,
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

    val keys: List<KeySpec> = buildKeys61()
    private val keyByMidi: Map<Int, KeySpec> = keys.associateBy { it.midi }
    private val whiteKeys = keys.filter { !it.isBlack }
    private val blackKeys = keys.filter { it.isBlack }

    private data class FingerState(
        val uFilter: OneEuroFilter1D,
        val vFilter: OneEuroFilter1D,
        val rawDipFilter: OneEuroFilter1D,
        val isoDipFilter: OneEuroFilter1D,
        var smoothU: Float,
        var smoothV: Float,
        var smoothRawDip: Float,
        var smoothIsoDip: Float,
        var baselineRawDip: Float,
        var baselineIsoDip: Float,
        var lastRawDip: Float,
        var lastIsoDip: Float,
        var lastRawVel: Float,
        var lastIsoVel: Float,
        var recentPeakDownVel: Float,
        var recentPeakDownMs: Long,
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
        var pressShadowAnchor: Float,
        var pressDipAnchor: Float,
        var touchHoldFrames: Int,
        var releaseGraceFrames: Int,
        var missingSinceMs: Long,
    )

    private val states = HashMap<Int, FingerState>()
    private val heldFingersByMidi = HashMap<Int, MutableSet<Int>>()

    @Volatile
    var sensitivity: Float = 0.55f

    @Volatile
    var micTriggerEnabled: Boolean = true

    companion object {
        private const val KEY_EDGE_HYSTERESIS_U = 0.0065f
        private const val KEY_EDGE_HYSTERESIS_V = 0.045f
        private const val MIN_NOTE_HOLD_MS = 35L
        private const val MISSING_FINGER_GRACE_MS = 120L
        private const val RELEASE_CONFIRM_FRAMES = 2
        private const val HARD_STOP_SYNC_WINDOW_MS = 45L
    }

    fun midiToName(midi: Int): String = "${noteNames[midi % 12]}${(midi / 12) - 1}"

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
        if (u < 0f || u > 1f || v < 0f || v > 1f) return null
        if (v <= blackHeight) {
            for (bk in blackKeys) {
                if (u in bk.u0..bk.u1) return bk
            }
        }
        val idx = (u * 36f).toInt().coerceIn(0, whiteKeys.lastIndex)
        return whiteKeys[idx]
    }

    private fun isStillInsideHeldKey(midi: Int, u: Float, v: Float): Boolean {
        val k = keyByMidi[midi] ?: return false
        if (u < -0.02f || u > 1.02f || v < -0.04f || v > 1.06f) return false
        if (k.isBlack) {
            return u in (k.u0 - KEY_EDGE_HYSTERESIS_U)..(k.u1 + KEY_EDGE_HYSTERESIS_U) &&
                v <= (k.v1 + KEY_EDGE_HYSTERESIS_V)
        }
        val insideWhite = u in (k.u0 - KEY_EDGE_HYSTERESIS_U)..(k.u1 + KEY_EDGE_HYSTERESIS_U)
        if (!insideWhite) return false
        if (v < blackHeight - KEY_EDGE_HYSTERESIS_V) {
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
    ): Pair<List<NoteEvent>, Boolean> {
        val events = ArrayList<NoteEvent>()
        val seen = HashSet<Int>()
        var consumedMicTap = false
        val frameNowMs = samples.maxOfOrNull { it.timestampMs } ?: System.currentTimeMillis()
        val tapTs = if (acousticTapTimestampMs > 0L) acousticTapTimestampMs else frameNowMs

        val s = sensitivity.coerceIn(0.1f, 1.0f)
        val isoDeltaThreshold = 0.17f - s * 0.095f        // Isolated finger downward displacement vs hover
        val rawDeltaThreshold = 0.22f - s * 0.12f         // Total palm-plane downward displacement
        val minDownVel = 1.05f - s * 0.58f                // Downward strike velocity threshold
        val minHardStopDecel = 1.35f - s * 0.72f          // Sharp table-impact deceleration threshold
        val shadowTouchThreshold = 0.52f - s * 0.22f      // Zero-gap shadow-contact threshold
        val shadowReleaseThreshold = shadowTouchThreshold - 0.16f
        val shadowDeltaThreshold = 0.14f - s * 0.065f
        val micThreshold = 0.34f - s * 0.18f
        val hasMicTap = micTriggerEnabled && acousticTapStrength >= micThreshold

        data class StrikeCandidate(
            val sample: FingerKeyboardSample,
            val state: FingerState,
            val key: KeySpec,
            val handSlot: Int,
            val impactScore: Float,
            val velocity: Float,
            val hardStopSynced: Boolean,
        )

        val visualCandidates = ArrayList<StrikeCandidate>()
        val micCandidates = ArrayList<StrikeCandidate>()

        for (sample in samples) {
            seen.add(sample.fingerId)
            val prev = states[sample.fingerId]

            if (prev == null) {
                val uF = OneEuroFilter1D(minCutoff = 3.2f, beta = 18f)
                val vF = OneEuroFilter1D(minCutoff = 3.2f, beta = 18f)
                val rF = OneEuroFilter1D(minCutoff = 4.5f, beta = 26f)
                val iF = OneEuroFilter1D(minCutoff = 4.5f, beta = 28f)
                uF.filter(sample.u, 0.016f)
                vF.filter(sample.v, 0.016f)
                rF.filter(sample.knuckleDip, 0.016f)
                iF.filter(sample.isolatedDip, 0.016f)

                states[sample.fingerId] = FingerState(
                    uFilter = uF,
                    vFilter = vF,
                    rawDipFilter = rF,
                    isoDipFilter = iF,
                    smoothU = sample.u,
                    smoothV = sample.v,
                    smoothRawDip = sample.knuckleDip,
                    smoothIsoDip = sample.isolatedDip,
                    baselineRawDip = sample.knuckleDip,
                    baselineIsoDip = sample.isolatedDip,
                    lastRawDip = sample.knuckleDip,
                    lastIsoDip = sample.isolatedDip,
                    lastRawVel = 0f,
                    lastIsoVel = 0f,
                    recentPeakDownVel = 0f,
                    recentPeakDownMs = 0L,
                    hardStopScore = 0f,
                    hardStopTimeMs = 0L,
                    smoothShadow = sample.shadowContact,
                    baselineShadow = min(sample.shadowContact, 0.30f),
                    lastU = sample.u,
                    lastV = sample.v,
                    lastTimeMs = sample.timestampMs,
                    activeMidi = null,
                    lastTriggerMs = -10_000L,
                    holdStartMs = 0L,
                    pressShadowAnchor = 0f,
                    pressDipAnchor = 0f,
                    touchHoldFrames = 0,
                    releaseGraceFrames = 0,
                    missingSinceMs = 0L,
                )
                continue
            }

            prev.missingSinceMs = 0L
            val dtSec = max(0.008f, (sample.timestampMs - prev.lastTimeMs) / 1000f)

            // 1. One-Euro adaptive filtering: zero lag on fast strikes, rock-steady when holding
            val nextU = prev.uFilter.filter(sample.u, dtSec)
            val nextV = prev.vFilter.filter(sample.v, dtSec)
            val nextRawDip = prev.rawDipFilter.filter(sample.knuckleDip, dtSec)
            val nextIsoDip = prev.isoDipFilter.filter(sample.isolatedDip, dtSec)
            val nextShadow = prev.smoothShadow * 0.35f + sample.shadowContact * 0.65f

            val rawVel = (nextRawDip - prev.lastRawDip) / dtSec
            val isoVel = (nextIsoDip - prev.lastIsoDip) / dtSec
            val rawDecel = prev.lastRawVel - rawVel
            val isoDecel = prev.lastIsoVel - isoVel
            val lateralSpeed = (abs(nextU - prev.lastU) + abs(nextV - prev.lastV)) / dtSec

            // Combined active downward velocity emphasizing finger isolation over whole-hand bob
            val activeDownVel = isoVel * 0.72f + rawVel * 0.28f
            val activeDecel = isoDecel * 0.72f + rawDecel * 0.28f

            // Track recent downward speed peak (over last 55 ms) to detect crisp table Hard-Stop!
            if (activeDownVel > prev.recentPeakDownVel || sample.timestampMs - prev.recentPeakDownMs > 55L) {
                if (activeDownVel > 0.25f) {
                    prev.recentPeakDownVel = activeDownVel
                    prev.recentPeakDownMs = sample.timestampMs
                } else if (sample.timestampMs - prev.recentPeakDownMs > 55L) {
                    prev.recentPeakDownVel *= 0.55f
                }
            }

            // Hard-Stop detection: finger was moving down fast and just halted abruptly on the paper!
            val hadRecentDownwardStroke =
                prev.recentPeakDownVel >= minDownVel * 0.68f &&
                (sample.timestampMs - prev.recentPeakDownMs) <= 65L
            val haltedAbruptly = activeDownVel <= prev.recentPeakDownVel * 0.35f &&
                activeDecel >= minHardStopDecel
            if (hadRecentDownwardStroke && haltedAbruptly) {
                prev.hardStopScore = (prev.recentPeakDownVel * 0.55f + activeDecel * 0.45f)
                prev.hardStopTimeMs = sample.timestampMs
            } else if (sample.timestampMs - prev.hardStopTimeMs > 60L) {
                prev.hardStopScore = 0f
            }

            val rawDelta = nextRawDip - prev.baselineRawDip
            val isoDelta = nextIsoDip - prev.baselineIsoDip
            val shadowDelta = nextShadow - prev.baselineShadow
            val key = hitTest(nextU, nextV)
            val onBlackKey = key?.isBlack == true

            val strongContact = if (onBlackKey) {
                isoDelta >= isoDeltaThreshold * 0.75f || rawDelta >= rawDeltaThreshold * 0.85f
            } else {
                (nextShadow >= shadowTouchThreshold && shadowDelta >= shadowDeltaThreshold * 0.50f) ||
                    isoDelta >= isoDeltaThreshold * 1.05f
            }

            if (strongContact) {
                prev.touchHoldFrames = min(15, prev.touchHoldFrames + 1)
            } else {
                prev.touchHoldFrames = 0
                if (prev.activeMidi == null) {
                    prev.baselineRawDip = prev.baselineRawDip * 0.90f + nextRawDip * 0.10f
                    prev.baselineIsoDip = prev.baselineIsoDip * 0.88f + nextIsoDip * 0.12f
                    prev.baselineShadow = prev.baselineShadow * 0.88f + min(nextShadow, 0.40f) * 0.12f
                }
            }

            // ── FAST, CRISP HOLD & RELEASE EVALUATION ──
            val prevMidi = prev.activeMidi
            if (prevMidi != null) {
                val heldMs = sample.timestampMs - prev.holdStartMs
                val stayedOnKey = isStillInsideHeldKey(prevMidi, nextU, nextV)
                val prevKeyIsBlack = keyByMidi[prevMidi]?.isBlack == true

                val adaptiveReleaseShadow = max(shadowReleaseThreshold, prev.pressShadowAnchor - 0.22f)
                val dipReleased = isoDelta < isoDeltaThreshold * 0.30f &&
                    (prev.pressDipAnchor - nextIsoDip) > isoDeltaThreshold * 0.32f
                val shadowReleased = prevKeyIsBlack || nextShadow < adaptiveReleaseShadow
                val clearlyLifted = dipReleased && shadowReleased
                val fastLiftOff = activeDownVel < -minDownVel * 1.10f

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

            // ── ZERO-DELAY STRIKE & MULTI-FINGER DISAMBIGUATION ──
            val elapsed = sample.timestampMs - prev.lastTriggerMs
            if (prev.activeMidi == null && key != null && elapsed >= debounceMs && lateralSpeed < 2.8f) {
                val handSlot = sample.fingerId / 5
                val hardStopFresh = prev.hardStopScore > 0f &&
                    abs(sample.timestampMs - prev.hardStopTimeMs) <= 35L
                val hardStopSyncedToMic = prev.hardStopScore > 0f &&
                    abs(prev.hardStopTimeMs - tapTs) <= HARD_STOP_SYNC_WINDOW_MS

                val shadowOk = onBlackKey ||
                    (nextShadow >= shadowTouchThreshold && shadowDelta >= shadowDeltaThreshold * 0.55f)

                // Composite multi-finger discriminability score: strongly rewards isolated finger + hard-stop!
                val impactScore =
                    (if (hardStopFresh) prev.hardStopScore * 1.65f else 0f) +
                    max(0f, isoDelta) * 4.2f +
                    max(0f, rawDelta) * 1.1f +
                    max(0f, activeDownVel) * 0.85f +
                    (if (onBlackKey) 0.35f else nextShadow * 1.25f + max(0f, shadowDelta) * 1.1f)

                // Frame-0 Visual Strike Triggers (no multi-frame wait!)
                val hardStopVisualStrike =
                    hardStopFresh &&
                    (isoDelta >= isoDeltaThreshold * 0.45f || rawDelta >= rawDeltaThreshold * 0.55f) &&
                    (shadowOk || prev.hardStopScore >= minHardStopDecel * 1.35f)

                val isolatedFastStrike =
                    isoDelta >= isoDeltaThreshold * 0.95f &&
                    activeDownVel >= minDownVel * 0.78f &&
                    (shadowOk || isoDelta >= isoDeltaThreshold * 1.30f)

                val steadyLegatoTouch =
                    prev.touchHoldFrames >= 2 &&
                    lateralSpeed < 0.55f &&
                    isoDelta >= isoDeltaThreshold * 0.90f &&
                    shadowOk

                if (hardStopVisualStrike || isolatedFastStrike || steadyLegatoTouch) {
                    val dyn = max(prev.hardStopScore * 0.6f, activeDownVel) / (minDownVel * 2.5f)
                    val vel = min(1f, 0.38f + dyn.coerceIn(0f, 1f) * 0.46f + nextShadow * 0.16f)
                    visualCandidates.add(
                        StrikeCandidate(sample, prev, key, handSlot, impactScore, vel, hardStopSyncedToMic)
                    )
                } else if (hasMicTap) {
                    // Acoustic desk-tap candidate: heavily prioritizes the exact finger with a Hard-Stop at tapTs!
                    val micSyncScore =
                        (if (hardStopSyncedToMic) prev.hardStopScore * 2.6f + 1.8f else 0f) +
                        max(0f, prev.recentPeakDownVel) * (if (sample.timestampMs - prev.recentPeakDownMs <= 50L) 1.2f else 0f) +
                        max(0f, isoDelta) * 4.5f +
                        max(0f, activeDownVel) * 0.95f +
                        (if (onBlackKey) 0.30f else nextShadow * 1.35f + max(0f, shadowDelta) * 1.2f)

                    val hasMeaningfulMotion =
                        hardStopSyncedToMic ||
                        isoDelta >= isoDeltaThreshold * 0.30f ||
                        activeDownVel >= minDownVel * 0.35f ||
                        (!onBlackKey && nextShadow >= shadowTouchThreshold && shadowDelta >= shadowDeltaThreshold * 0.4f)

                    if (hasMeaningfulMotion) {
                        val vel = min(1f, 0.42f + acousticTapStrength * 0.58f)
                        micCandidates.add(
                            StrikeCandidate(sample, prev, key, handSlot, micSyncScore, vel, hardStopSyncedToMic)
                        )
                    }
                }
            }

            prev.smoothU = nextU
            prev.smoothV = nextV
            prev.smoothRawDip = nextRawDip
            prev.smoothIsoDip = nextIsoDip
            prev.lastRawDip = nextRawDip
            prev.lastIsoDip = nextIsoDip
            prev.lastRawVel = rawVel
            prev.lastIsoVel = isoVel
            prev.smoothShadow = nextShadow
            prev.lastU = nextU
            prev.lastV = nextV
            prev.lastTimeMs = sample.timestampMs
        }

        // ── INTRA-HAND DOMINANCE FILTER FOR VISUAL STRIKES ──
        // If 1 finger strikes hard and drags a neighbor slightly over threshold on the same hand,
        // keep ONLY the dominant striking finger(s) (>= 66% of hand's top impactScore)!
        if (visualCandidates.isNotEmpty()) {
            val byHand = visualCandidates.groupBy { it.handSlot }
            for ((_, handCands) in byHand) {
                val topHandScore = handCands.maxOf { it.impactScore }
                val winners = handCands.filter { it.impactScore >= topHandScore * 0.66f }
                for (w in winners) {
                    triggerFinger(
                        w.sample.fingerId,
                        w.key.midi,
                        w.velocity,
                        w.sample.timestampMs,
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

        // ── ACOUSTIC MIC-TAP + HARD-STOP RESOLUTION (Single Note vs. Crisp Multi-Finger Chord) ──
        if (hasMicTap && !consumedMicTap && micCandidates.isNotEmpty()) {
            // Filter out any finger that just triggered visually above
            val remaining = micCandidates.filter { it.state.activeMidi == null }
            if (remaining.isNotEmpty()) {
                val sorted = remaining.sortedByDescending { it.impactScore }
                val top = sorted.first()
                // Strict 76% band on same hand prevents passive neighbor triggers; 65% across opposite hand allows 2-hand chords!
                val winners = sorted.filter { cand ->
                    val ratio = if (cand.handSlot == top.handSlot) 0.76f else 0.65f
                    cand.impactScore >= top.impactScore * ratio
                }.take(6)

                for (w in winners) {
                    triggerFinger(
                        w.sample.fingerId,
                        w.key.midi,
                        w.velocity,
                        w.sample.timestampMs,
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

        // 3. Clean up fingers that left the camera frame (120ms occlusion grace for held chords)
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

        return Pair(events, consumedMicTap)
    }

    private fun triggerFinger(
        fingerId: Int,
        midi: Int,
        velocity: Float,
        timestampMs: Long,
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

    private fun buildKeys61(): List<KeySpec> {
        val result = ArrayList<KeySpec>(61)
        val whiteStep = 1f / 36f
        val blackHalf = (whiteStep * 0.60f) / 2f
        var whiteIdx = 0

        for (midi in 36..96) {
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
