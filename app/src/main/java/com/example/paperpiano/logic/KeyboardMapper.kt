package com.example.paperpiano.logic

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
    val shadowContact: Float = 0f, // 0..1: 1.0 = fingertip meets dark contact shadow on paper
    val timestampMs: Long,
)

sealed interface NoteEvent {
    data class NoteOn(val midi: Int, val velocity: Float) : NoteEvent
    data class NoteOff(val midi: Int) : NoteEvent
}

/**
 * Modul B & C: Millimetergenaues 61-Tasten-Mapping (C2=36 bis C7=96) mit handgrößen-normierter
 * Fingerdruck-, Schatten- und Mikrofon-Tap-Erkennung (inkl. Schwarze-Tasten-Ausgleich & Akkord-Haltedauer).
 */
class KeyboardMapper(
    private val debounceMs: Long = 60L,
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
        var smoothU: Float,
        var smoothV: Float,
        var smoothDip: Float,
        var baselineDip: Float,
        var lastDip: Float,
        var lastDipVel: Float,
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
        private const val MIN_NOTE_HOLD_MS = 45L
        private const val MISSING_FINGER_GRACE_MS = 140L
        private const val RELEASE_CONFIRM_FRAMES = 3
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
    ): Pair<List<NoteEvent>, Boolean> {
        val events = ArrayList<NoteEvent>()
        val seen = HashSet<Int>()
        var consumedMicTap = false
        val frameNowMs = samples.maxOfOrNull { it.timestampMs } ?: System.currentTimeMillis()

        // Scale-invariant thresholds driven smoothly by sensitivity (0.1 = strict, 0.55 = default, 1.0 = light)
        val s = sensitivity.coerceIn(0.1f, 1.0f)
        val dipDeltaThreshold = 0.24f - s * 0.13f          // 0.23 (strict) -> 0.17 (default) -> 0.11 (light)
        val minDownwardVel = 1.15f - s * 0.65f             // Hand-scale-normalized downward impulse speed
        val shadowTouchThreshold = 0.50f - s * 0.22f       // 0.48 (strict) -> 0.38 (default) -> 0.28 (light)
        val shadowReleaseThreshold = shadowTouchThreshold - 0.15f
        val shadowDeltaThreshold = 0.15f - s * 0.07f
        val micThreshold = 0.38f - s * 0.20f
        val hasMicTap = micTriggerEnabled && acousticTapStrength >= micThreshold

        data class Candidate(
            val sample: FingerKeyboardSample,
            val state: FingerState,
            val key: KeySpec,
            val score: Float,
        )

        val micCandidates = ArrayList<Candidate>()

        for (sample in samples) {
            seen.add(sample.fingerId)
            val prev = states[sample.fingerId]

            if (prev == null) {
                states[sample.fingerId] = FingerState(
                    smoothU = sample.u,
                    smoothV = sample.v,
                    smoothDip = sample.knuckleDip,
                    baselineDip = sample.knuckleDip,
                    lastDip = sample.knuckleDip,
                    lastDipVel = 0f,
                    smoothShadow = sample.shadowContact,
                    baselineShadow = min(sample.shadowContact, 0.32f),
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
            val dtSec = max(0.010f, (sample.timestampMs - prev.lastTimeMs) / 1000f)

            // Responsive position smoothing: snappy on jumps, steady when pressing/holding a key
            val rawMove = abs(sample.u - prev.smoothU) + abs(sample.v - prev.smoothV)
            val posAlpha = if (rawMove > 0.020f) 0.78f else 0.50f
            val nextU = prev.smoothU * (1f - posAlpha) + sample.u * posAlpha
            val nextV = prev.smoothV * (1f - posAlpha) + sample.v * posAlpha

            val nextSmoothDip = prev.smoothDip * 0.42f + sample.knuckleDip * 0.58f
            val nextSmoothShadow = prev.smoothShadow * 0.45f + sample.shadowContact * 0.55f

            val dipVel = (nextSmoothDip - prev.lastDip) / dtSec
            val decel = prev.lastDipVel - dipVel
            val lateralSpeed = (abs(nextU - prev.lastU) + abs(nextV - prev.lastV)) / dtSec

            val shadowDelta = nextSmoothShadow - prev.baselineShadow
            val dipDelta = nextSmoothDip - prev.baselineDip
            val key = hitTest(nextU, nextV)
            val onBlackKey = key?.isBlack == true

            // Physical contact indicator (shadow on white keys, or strong dip flexion on black keys)
            val strongContact = if (onBlackKey) {
                dipDelta >= dipDeltaThreshold * 0.85f
            } else {
                (nextSmoothShadow >= shadowTouchThreshold && shadowDelta >= shadowDeltaThreshold * 0.55f) ||
                    dipDelta >= dipDeltaThreshold * 1.15f
            }

            if (strongContact) {
                prev.touchHoldFrames = min(15, prev.touchHoldFrames + 1)
            } else {
                prev.touchHoldFrames = 0
                if (prev.activeMidi == null) {
                    // Gently track hover baseline when finger is relaxed above keys
                    prev.baselineDip = prev.baselineDip * 0.91f + nextSmoothDip * 0.09f
                    prev.baselineShadow = prev.baselineShadow * 0.90f + min(nextSmoothShadow, 0.42f) * 0.10f
                }
            }

            // ── HOLD DURATION & RELEASE EVALUATION ──
            val prevMidi = prev.activeMidi
            if (prevMidi != null) {
                val heldMs = sample.timestampMs - prev.holdStartMs
                val stayedOnKey = isStillInsideHeldKey(prevMidi, nextU, nextV)
                val prevKeyIsBlack = keyByMidi[prevMidi]?.isBlack == true

                val adaptiveReleaseShadow = max(shadowReleaseThreshold, prev.pressShadowAnchor - 0.22f)
                val dipReleased = dipDelta < dipDeltaThreshold * 0.35f &&
                    (prev.pressDipAnchor - nextSmoothDip) > dipDeltaThreshold * 0.35f
                val shadowReleased = prevKeyIsBlack || nextSmoothShadow < adaptiveReleaseShadow
                val clearlyLifted = dipReleased && shadowReleased
                val fastLiftOff = dipVel < -minDownwardVel * 1.25f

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

            // ── STRIKE & CHORD TRIGGER EVALUATION ──
            val elapsed = sample.timestampMs - prev.lastTriggerMs
            if (prev.activeMidi == null && key != null && elapsed >= debounceMs && lateralSpeed < 2.6f) {
                // 1a. Crisp downward finger press (works reliably on BOTH white and black keys!)
                val hasDownwardImpulse =
                    (dipVel >= minDownwardVel || decel >= minDownwardVel * 1.05f) &&
                    dipDelta >= dipDeltaThreshold * 0.55f

                // 1b. Strong direct dip press even with quiet touch (doesn't require a loud table knock!)
                val strongDipStrike =
                    dipDelta >= dipDeltaThreshold * 1.10f &&
                    (dipVel >= minDownwardVel * 0.45f || decel >= minDownwardVel * 0.55f)

                // 1c. Shadow-assisted visual touch on white keys
                val shadowConfirmedPress =
                    !onBlackKey &&
                    nextSmoothShadow >= shadowTouchThreshold &&
                    shadowDelta >= shadowDeltaThreshold * 0.70f &&
                    (hasDownwardImpulse || (prev.touchHoldFrames >= 2 && dipDelta >= dipDeltaThreshold * 0.45f))

                // 1d. Confirmed steady chord press (gentle 2nd/3rd chord finger held down)
                val steadyChordPress =
                    prev.touchHoldFrames >= 3 &&
                    lateralSpeed < 0.60f &&
                    dipDelta >= dipDeltaThreshold * 0.90f

                if (strongDipStrike || shadowConfirmedPress || (onBlackKey && hasDownwardImpulse) || steadyChordPress) {
                    val impulseNorm = min(1f, max(dipVel, decel) / (minDownwardVel * 2.8f)).coerceIn(0f, 1f)
                    val vel = min(1f, 0.38f + impulseNorm * 0.44f + nextSmoothShadow * 0.18f)
                    triggerFinger(
                        sample.fingerId,
                        key.midi,
                        vel,
                        sample.timestampMs,
                        nextSmoothShadow,
                        nextSmoothDip,
                        prev,
                        events,
                    )
                } else if (hasMicTap) {
                    val contactScore = max(0f, dipDelta) * 2.8f +
                        max(0f, dipVel) * 0.45f +
                        (if (onBlackKey) 0.45f else nextSmoothShadow * 1.15f + max(0f, shadowDelta))
                    if (dipDelta >= dipDeltaThreshold * 0.25f || dipVel >= minDownwardVel * 0.25f || nextSmoothShadow >= shadowReleaseThreshold * 0.8f) {
                        micCandidates.add(Candidate(sample, prev, key, contactScore))
                    }
                }
            }

            prev.smoothU = nextU
            prev.smoothV = nextV
            prev.smoothDip = nextSmoothDip
            prev.lastDip = nextSmoothDip
            prev.lastDipVel = dipVel
            prev.smoothShadow = nextSmoothShadow
            prev.lastU = nextU
            prev.lastV = nextV
            prev.lastTimeMs = sample.timestampMs
        }

        // 2. Acoustic Mic-Tap Fusion (up to 6 simultaneous chord fingers)
        if (hasMicTap && micCandidates.isNotEmpty()) {
            micCandidates.sortByDescending { it.score }
            val topScore = micCandidates.first().score
            val winners = micCandidates.filter { it.score >= topScore * 0.65f }.take(6)
            for (winner in winners) {
                val vel = min(1f, 0.40f + acousticTapStrength * 0.60f)
                triggerFinger(
                    winner.sample.fingerId,
                    winner.key.midi,
                    vel,
                    winner.sample.timestampMs,
                    winner.state.smoothShadow,
                    winner.state.smoothDip,
                    winner.state,
                    events,
                )
                consumedMicTap = true
            }
        }

        // 3. Clean up fingers that left the camera frame (140ms occlusion grace for held chords)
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
