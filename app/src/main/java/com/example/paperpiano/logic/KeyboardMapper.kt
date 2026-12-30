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
 * Modul B & C: Millimetergenaues 61-Tasten-Mapping (C2=36 bis C7=96, 36 weiße + 25 schwarze Tasten)
 * inkl. echter Klavier-Halbton-Offsets (identisch zum gedruckten SVG-Bogen!) sowie präziser
 * Einzel- und Akkord-Haltedauer-Erkennung:
 * 1) Schatten-Kontakt (Fingerspitze trifft ihren eigenen Schatten auf dem Papier)
 * 2) Finger-Abwärtsimpuls & statischer Haltedruck (auch für leise gehaltene 2./3. Akkordtöne)
 * 3) Akustischer Mikrofon-Tap (Tisch-Klopfen über AudioRecord-Transienten-Detektor, bis zu 6-stimmige Akkorde)
 * 4) Tasten-Hysterese & Auslöse-Stabilisierung: Gehaltene Töne bleiben exakt so lange aktiv,
 *    wie der Finger auf der Taste ruht, und brechen bei kurzem Tracking-Flackern nicht ab.
 */
class KeyboardMapper(
    private val debounceMs: Long = 65L,
    private val maxPolyphony: Int = 10,
) {
    private val noteNames = arrayOf("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")
    private val blackSemitones = setOf(1, 3, 6, 8, 10)
    // Exact black-key center offsets matching PrintableTemplateView / keyboardGeometry.ts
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

    var sensitivity: Float = 0.55f
    var micTriggerEnabled: Boolean = true

    companion object {
        // Hysteresis margin (~25% of one white key width) so held notes don't drop from 1mm finger roll
        private const val KEY_EDGE_HYSTERESIS_U = 0.007f
        private const val KEY_EDGE_HYSTERESIS_V = 0.045f
        private const val MIN_NOTE_HOLD_MS = 45L
        private const val MISSING_FINGER_GRACE_MS = 120L
        private const val RELEASE_CONFIRM_FRAMES = 3
    }

    fun midiToName(midi: Int): String = "${noteNames[midi % 12]}${(midi / 12) - 1}"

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

    /** Checks whether a finger is still within its currently held key including edge hysteresis. */
    private fun isStillInsideHeldKey(midi: Int, u: Float, v: Float): Boolean {
        val k = keyByMidi[midi] ?: return false
        if (u < -0.02f || u > 1.02f || v < -0.04f || v > 1.06f) return false
        if (k.isBlack) {
            return u in (k.u0 - KEY_EDGE_HYSTERESIS_U)..(k.u1 + KEY_EDGE_HYSTERESIS_U) &&
                v <= (k.v1 + KEY_EDGE_HYSTERESIS_V)
        }
        // White key: allow slight roll near borders, unless finger moves decisively onto an adjacent black key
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

    /**
     * Processes one frame of fingertip samples + recent acoustic desk-tap strength.
     * Returns (noteEvents, consumedAcousticTap).
     */
    fun processFrame(
        samples: List<FingerKeyboardSample>,
        acousticTapStrength: Float,
    ): Pair<List<NoteEvent>, Boolean> {
        val events = ArrayList<NoteEvent>()
        val seen = HashSet<Int>()
        var consumedMicTap = false
        val frameNowMs = samples.maxOfOrNull { it.timestampMs } ?: System.currentTimeMillis()

        // Calibrated thresholds driven intuitively by sensitivity (0.1 = strict, 0.55 = balanced, 1.0 = light)
        val s = sensitivity.coerceIn(0.1f, 1.0f)
        val shadowTouchThreshold = 0.55f - s * 0.23f      // 0.53 (strict) -> 0.42 (default) -> 0.32 (light)
        val shadowReleaseThreshold = shadowTouchThreshold - 0.16f
        val shadowDeltaThreshold = 0.19f - s * 0.085f     // Required shadow darkening vs hover baseline
        val dipDeltaThreshold = 0.045f - s * 0.020f       // Downward finger flex delta relative to hover
        val minDownwardVel = 0.24f - s * 0.13f            // Minimum downward speed for dynamic tap
        val micThreshold = 0.40f - s * 0.22f              // 0.38 (strict) -> 0.28 (default) -> 0.18 (light)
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
                    baselineShadow = min(sample.shadowContact, 0.35f),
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

            // Adaptive position smoothing: crisp on fast jumps, rock-solid when holding a key
            val rawMove = abs(sample.u - prev.smoothU) + abs(sample.v - prev.smoothV)
            val posAlpha = if (rawMove > 0.025f) 0.72f else 0.45f
            val nextU = prev.smoothU * (1f - posAlpha) + sample.u * posAlpha
            val nextV = prev.smoothV * (1f - posAlpha) + sample.v * posAlpha

            // Low-pass filter MediaPipe landmark jitter & shadow noise
            val nextSmoothDip = prev.smoothDip * 0.48f + sample.knuckleDip * 0.52f
            val nextSmoothShadow = prev.smoothShadow * 0.45f + sample.shadowContact * 0.55f

            val dipVel = (nextSmoothDip - prev.lastDip) / dtSec
            val decel = prev.lastDipVel - dipVel
            val lateralSpeed = (abs(nextU - prev.lastU) + abs(nextV - prev.lastV)) / dtSec

            val shadowDelta = nextSmoothShadow - prev.baselineShadow
            val dipDelta = nextSmoothDip - prev.baselineDip
            val key = hitTest(nextU, nextV)

            // Determine if finger is physically resting on the printed key
            val strongShadowContact =
                nextSmoothShadow >= shadowTouchThreshold && shadowDelta >= shadowDeltaThreshold * 0.65f

            if (strongShadowContact) {
                prev.touchHoldFrames = min(15, prev.touchHoldFrames + 1)
            } else {
                prev.touchHoldFrames = 0
                // Adapt resting hover baseline ONLY while finger is clearly NOT holding a key
                if (prev.activeMidi == null) {
                    prev.baselineDip = prev.baselineDip * 0.92f + nextSmoothDip * 0.08f
                    prev.baselineShadow = prev.baselineShadow * 0.90f + min(nextSmoothShadow, 0.44f) * 0.10f
                }
            }

            // ── HOLD DURATION & RELEASE EVALUATION ──
            val prevMidi = prev.activeMidi
            if (prevMidi != null) {
                val heldMs = sample.timestampMs - prev.holdStartMs
                val stayedOnKey = isStillInsideHeldKey(prevMidi, nextU, nextV)

                // Release threshold adapts slightly to the contact level recorded when this note was pressed
                val adaptiveReleaseShadow = max(shadowReleaseThreshold, prev.pressShadowAnchor - 0.22f)
                val clearlyLifted = nextSmoothShadow < adaptiveReleaseShadow &&
                    dipDelta < dipDeltaThreshold * 0.40f
                val fastLiftOff = dipVel < -minDownwardVel * 1.55f &&
                    nextSmoothShadow < shadowTouchThreshold - 0.05f

                if (!stayedOnKey) {
                    // Finger slid decisively onto another key or off the keyboard -> release immediately
                    releaseFinger(sample.fingerId, prevMidi, events)
                    prev.activeMidi = null
                    prev.releaseGraceFrames = 0
                } else if (heldMs >= MIN_NOTE_HOLD_MS && (clearlyLifted || fastLiftOff)) {
                    prev.releaseGraceFrames++
                    // Fast deliberate pull-up releases immediately; gentle lift confirms over 3 frames (~50ms)
                    // so sustained notes/chords never cut out from a 1-frame shadow or landmark glitch!
                    if (fastLiftOff || prev.releaseGraceFrames >= RELEASE_CONFIRM_FRAMES) {
                        releaseFinger(sample.fingerId, prevMidi, events)
                        prev.activeMidi = null
                        prev.releaseGraceFrames = 0
                    }
                } else {
                    // Finger is still firmly resting on the key -> keep holding note!
                    prev.releaseGraceFrames = 0
                }
            }

            // ── STRIKE & LEGATO/CHORD TRIGGER EVALUATION ──
            val elapsed = sample.timestampMs - prev.lastTriggerMs
            if (prev.activeMidi == null && key != null && elapsed >= debounceMs && lateralSpeed < 2.4f) {
                // 1a. Dynamic Visual Tap (downward press + contact shadow)
                val hasDownwardPress =
                    (dipVel >= minDownwardVel || decel >= minDownwardVel * 1.15f) &&
                    dipDelta >= dipDeltaThreshold * 0.50f

                val visualShadowOk = if (micTriggerEnabled) {
                    nextSmoothShadow >= shadowTouchThreshold + 0.06f &&
                        shadowDelta >= shadowDeltaThreshold * 0.90f &&
                        prev.touchHoldFrames >= 1
                } else {
                    strongShadowContact
                }

                // 1b. Confirmed Static / Legato Press (for gently pressing and holding a 2nd/3rd chord key without a loud knock)
                val steadyChordPress =
                    prev.touchHoldFrames >= 3 &&
                    lateralSpeed < 0.55f &&
                    nextSmoothShadow >= shadowTouchThreshold + 0.07f &&
                    shadowDelta >= shadowDeltaThreshold &&
                    dipDelta >= dipDeltaThreshold * 0.70f

                if ((visualShadowOk && hasDownwardPress) || steadyChordPress) {
                    val vel = if (steadyChordPress && !hasDownwardPress) {
                        min(0.82f, 0.34f + nextSmoothShadow * 0.48f)
                    } else {
                        min(
                            1f,
                            0.36f + min(1f, (max(dipVel, decel) * 0.45f + nextSmoothShadow * 0.55f)) * 0.64f,
                        )
                    }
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
                    // Collect candidates for acoustic desk-tap fusion (supports multi-finger chords)
                    val contactScore = nextSmoothShadow * 1.35f + max(0f, shadowDelta) * 1.25f +
                        max(0f, dipDelta) * 4.5f + max(0f, dipVel) * 0.45f
                    if (nextSmoothShadow >= shadowReleaseThreshold * 0.75f || dipDelta >= 0.01f || dipVel >= 0.08f) {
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

        // 2. Acoustic Mic-Tap Resolution: supports up to 6 simultaneous chord fingers!
        if (hasMicTap && micCandidates.isNotEmpty()) {
            micCandidates.sortByDescending { it.score }
            val topScore = micCandidates.first().score
            val winners = micCandidates.filter { it.score >= topScore * 0.68f }.take(6)
            for (winner in winners) {
                val vel = min(1f, 0.38f + acousticTapStrength * 0.62f)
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

        // 3. Clean up fingers that left the camera frame (with brief 120ms occlusion grace for held chords)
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
