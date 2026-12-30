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
 * Modul B & C: 61-Tasten-Mapping (C2=36 bis C7=96, 36 weiße + 25 schwarze Tasten)
 * sowie 3-fach fusionierte Tap-Erkennung:
 * 1) Schatten-Kontakt (Fingerspitze trifft ihren eigenen Schatten auf dem Papier)
 * 2) Finger-Abwärtsimpuls (geglättete Gelenk-Absenkung + Abbremsung auf dem Papier)
 * 3) Akustischer Mikrofon-Tap (Tisch-Klopfen über AudioRecord-Transienten-Detektor)
 * Verhindert Fehltrigger in der Luft und löst beim echten Antippen zuverlässig aus.
 */
class KeyboardMapper(
    private val debounceMs: Long = 70L,
    private val maxPolyphony: Int = 10,
) {
    private val noteNames = arrayOf("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")
    private val blackSemitones = setOf(1, 3, 6, 8, 10)
    private val blackHeight = 0.62f

    val keys: List<KeySpec> = buildKeys61()
    private val whiteKeys = keys.filter { !it.isBlack }
    private val blackKeys = keys.filter { it.isBlack }

    private data class FingerState(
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
        var touchHoldFrames: Int,
    )

    private val states = HashMap<Int, FingerState>()
    private val heldFingersByMidi = HashMap<Int, MutableSet<Int>>()

    var sensitivity: Float = 0.55f
    var micTriggerEnabled: Boolean = true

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

        // Calibrated thresholds driven intuitively by sensitivity (0.1 = strict, 0.55 = balanced, 1.0 = light)
        val s = sensitivity.coerceIn(0.1f, 1.0f)
        val shadowTouchThreshold = 0.56f - s * 0.24f      // 0.53 (strict) -> 0.43 (default) -> 0.32 (light)
        val shadowReleaseThreshold = shadowTouchThreshold - 0.14f
        val shadowDeltaThreshold = 0.20f - s * 0.09f      // Required shadow darkening vs hover baseline
        val dipDeltaThreshold = 0.048f - s * 0.022f       // Downward finger flex delta relative to hover
        val minDownwardVel = 0.26f - s * 0.14f            // Minimum downward speed (prevents mid-air jitter)
        val micThreshold = 0.42f - s * 0.24f              // 0.40 (strict) -> 0.29 (default) -> 0.18 (light)
        val hasMicTap = micTriggerEnabled && acousticTapStrength >= micThreshold

        data class Candidate(
            val sample: FingerKeyboardSample,
            val state: FingerState,
            val key: KeySpec,
            val shadowDelta: Float,
            val dipDelta: Float,
            val dipVel: Float,
            val decel: Float,
            val score: Float,
        )

        val micCandidates = ArrayList<Candidate>()

        for (sample in samples) {
            seen.add(sample.fingerId)
            val key = hitTest(sample.u, sample.v)
            val prev = states[sample.fingerId]

            if (prev == null) {
                states[sample.fingerId] = FingerState(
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
                    touchHoldFrames = 0,
                )
                continue
            }

            val dtSec = max(0.008f, (sample.timestampMs - prev.lastTimeMs) / 1000f)

            // Low-pass filter MediaPipe landmark jitter & shadow noise
            val nextSmoothDip = prev.smoothDip * 0.50f + sample.knuckleDip * 0.50f
            val nextSmoothShadow = prev.smoothShadow * 0.45f + sample.shadowContact * 0.55f

            val dipVel = (nextSmoothDip - prev.lastDip) / dtSec
            val decel = prev.lastDipVel - dipVel
            val lateralSpeed = (abs(sample.u - prev.lastU) + abs(sample.v - prev.lastV)) / dtSec

            val shadowDelta = nextSmoothShadow - prev.baselineShadow
            val dipDelta = nextSmoothDip - prev.baselineDip

            // Determine if finger is physically in contact with the paper (shadow convergence + finger dip)
            val strongShadowContact = nextSmoothShadow >= shadowTouchThreshold && shadowDelta >= shadowDeltaThreshold * 0.65f
            val liftedOffPaper = nextSmoothShadow < shadowReleaseThreshold && dipDelta < dipDeltaThreshold * 0.45f

            if (strongShadowContact) {
                prev.touchHoldFrames = min(10, prev.touchHoldFrames + 1)
            } else {
                prev.touchHoldFrames = 0
                // Adapt resting hover baseline ONLY while finger is clearly hovering above paper
                if (prev.activeMidi == null) {
                    prev.baselineDip = prev.baselineDip * 0.92f + nextSmoothDip * 0.08f
                    prev.baselineShadow = prev.baselineShadow * 0.90f + min(nextSmoothShadow, 0.45f) * 0.10f
                }
            }

            // Release active note when finger lifts off paper or slides to another key
            val prevMidi = prev.activeMidi
            if (prevMidi != null) {
                val movedOffKey = key == null || key.midi != prevMidi
                val pulledUp = dipVel < -minDownwardVel * 1.15f && nextSmoothShadow < shadowTouchThreshold
                if (movedOffKey || liftedOffPaper || pulledUp) {
                    releaseFinger(sample.fingerId, prevMidi, events)
                    prev.activeMidi = null
                }
            }

            // Check strike conditions when finger is ready on a key
            val elapsed = sample.timestampMs - prev.lastTriggerMs
            if (prev.activeMidi == null && key != null && elapsed >= debounceMs && lateralSpeed < 2.4f) {
                // 1. Visual Shadow + Downward Tap Strike (requires BOTH contact shadow AND downward press!)
                val hasDownwardPress =
                    (dipVel >= minDownwardVel || decel >= minDownwardVel * 1.2f) &&
                    dipDelta >= dipDeltaThreshold * 0.55f

                // When Mic Trigger is enabled, require slightly firmer visual shadow+press so hovering NEVER false-triggers
                val visualShadowOk = if (micTriggerEnabled) {
                    nextSmoothShadow >= shadowTouchThreshold + 0.08f &&
                        shadowDelta >= shadowDeltaThreshold &&
                        prev.touchHoldFrames >= 1
                } else {
                    strongShadowContact
                }

                val visualStrike = visualShadowOk && hasDownwardPress

                if (visualStrike) {
                    val vel = min(
                        1f,
                        0.36f + min(1f, (max(dipVel, decel) * 0.45f + nextSmoothShadow * 0.55f)) * 0.64f,
                    )
                    triggerFinger(sample.fingerId, key.midi, vel, sample.timestampMs, prev, events)
                } else if (hasMicTap) {
                    // Collect candidates for acoustic desk-tap fusion (pick the finger(s) closest to paper)
                    val contactScore = nextSmoothShadow * 1.35f + max(0f, shadowDelta) * 1.2f +
                        max(0f, dipDelta) * 4.5f + max(0f, dipVel) * 0.45f
                    if (nextSmoothShadow >= shadowReleaseThreshold * 0.75f || dipDelta >= 0.01f || dipVel >= 0.08f) {
                        micCandidates.add(
                            Candidate(sample, prev, key, shadowDelta, dipDelta, dipVel, decel, contactScore)
                        )
                    }
                }
            }

            prev.smoothDip = nextSmoothDip
            prev.lastDip = nextSmoothDip
            prev.lastDipVel = dipVel
            prev.smoothShadow = nextSmoothShadow
            prev.lastU = sample.u
            prev.lastV = sample.v
            prev.lastTimeMs = sample.timestampMs
        }

        // 2. Acoustic Mic-Tap Resolution: trigger the finger(s) with strongest shadow/dip contact when desk tap is heard!
        if (hasMicTap && micCandidates.isNotEmpty()) {
            micCandidates.sortByDescending { it.score }
            val topScore = micCandidates.first().score
            // Allow chords (up to 3 simultaneous fingers within 78% of top contact score)
            val winners = micCandidates.filter { it.score >= topScore * 0.78f }.take(3)
            for (winner in winners) {
                val vel = min(1f, 0.38f + acousticTapStrength * 0.62f)
                triggerFinger(
                    winner.sample.fingerId,
                    winner.key.midi,
                    vel,
                    winner.sample.timestampMs,
                    winner.state,
                    events,
                )
                consumedMicTap = true
            }
        }

        // Clean up fingers that left the camera frame
        val iterator = states.entries.iterator()
        while (iterator.hasNext()) {
            val (id, st) = iterator.next()
            if (id !in seen) {
                st.activeMidi?.let { releaseFinger(id, it, events) }
                iterator.remove()
            }
        }

        return Pair(events, consumedMicTap)
    }

    private fun triggerFinger(
        fingerId: Int,
        midi: Int,
        velocity: Float,
        timestampMs: Long,
        state: FingerState,
        events: MutableList<NoteEvent>,
    ) {
        val alreadyPlaying = heldFingersByMidi.containsKey(midi)
        if (alreadyPlaying || heldFingersByMidi.size < maxPolyphony) {
            state.activeMidi = midi
            state.lastTriggerMs = timestampMs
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
                val center = whiteIdx * whiteStep
                result.add(KeySpec(midi, midiToName(midi), true, center - blackHalf, center + blackHalf, blackHeight))
            }
        }
        return result
    }
}
