package com.example.paperpiano.logic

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
    val timestampMs: Long,
)

sealed interface NoteEvent {
    data class NoteOn(val midi: Int, val velocity: Float) : NoteEvent
    data class NoteOff(val midi: Int) : NoteEvent
}

/**
 * Modul B & C: 61-Tasten-Mapping (C2=36 bis C7=96, 36 weiße + 25 schwarze Tasten)
 * sowie hybride Tap-Erkennung (visueller Abwärts-Impuls + optionaler AudioRecord-Peak)
 * mit 40 ms Debounce/Hysterese und bis zu 10 gleichzeitigen Stimmen.
 */
class KeyboardMapper(
    private val debounceMs: Long = 40L,
    private val maxPolyphony: Int = 10,
) {
    private val noteNames = arrayOf("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")
    private val blackSemitones = setOf(1, 3, 6, 8, 10)
    private val blackHeight = 0.62f

    val keys: List<KeySpec> = buildKeys61()
    private val whiteKeys = keys.filter { !it.isBlack }
    private val blackKeys = keys.filter { it.isBlack }

    private data class FingerState(
        var lastZ: Float,
        var lastVelZ: Float,
        var lastTimeMs: Long,
        var activeMidi: Int?,
        var lastTriggerMs: Long,
    )

    private val states = HashMap<Int, FingerState>()
    private val heldFingersByMidi = HashMap<Int, MutableSet<Int>>()

    var sensitivity: Float = 0.65f
    var micTriggerEnabled: Boolean = false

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

    fun processFrame(samples: List<FingerKeyboardSample>, acousticPeak: Float): List<NoteEvent> {
        val events = ArrayList<NoteEvent>()
        val seen = HashSet<Int>()

        val touchZ = 0.08f + sensitivity * 0.14f
        val liftZ = touchZ + 0.06f
        val minImpulse = max(0.05f, 0.36f - sensitivity * 0.28f)
        val micThreshold = max(0.12f, 0.55f - sensitivity * 0.35f)
        val hasMicStrike = micTriggerEnabled && acousticPeak >= micThreshold

        for (sample in samples) {
            seen.add(sample.fingerId)
            val prev = states[sample.fingerId]
            val key = hitTest(sample.u, sample.v)

            if (prev == null) {
                states[sample.fingerId] = FingerState(sample.z, 0f, sample.timestampMs, null, -10_000L)
                continue
            }

            val dtSec = max(0.004f, (sample.timestampMs - prev.lastTimeMs) / 1000f)
            val velZ = (prev.lastZ - sample.z) / dtSec
            val decelImpulse = prev.lastVelZ - velZ

            val onPaper = sample.z <= touchZ
            val lifted = sample.z >= liftZ

            val prevMidi = prev.activeMidi
            if (prevMidi != null && (lifted || key == null || key.midi != prevMidi)) {
                releaseFinger(sample.fingerId, prevMidi, events)
                prev.activeMidi = null
            }

            if (prev.activeMidi == null && key != null && onPaper) {
                val elapsed = sample.timestampMs - prev.lastTriggerMs
                val visualStrike = (prev.lastZ > touchZ && velZ >= minImpulse) || decelImpulse >= minImpulse
                val micStrike = hasMicStrike && sample.z <= touchZ + 0.04f

                if ((visualStrike || micStrike) && elapsed >= debounceMs) {
                    val alreadyPlaying = heldFingersByMidi.containsKey(key.midi)
                    if (alreadyPlaying || heldFingersByMidi.size < maxPolyphony) {
                        val vel = if (micStrike) {
                            min(1f, 0.35f + acousticPeak * 0.65f)
                        } else {
                            min(1f, 0.38f + min(1f, max(velZ, decelImpulse) / 2.2f) * 0.62f)
                        }
                        prev.activeMidi = key.midi
                        prev.lastTriggerMs = sample.timestampMs
                        heldFingersByMidi.getOrPut(key.midi) { HashSet() }.add(sample.fingerId)
                        events.add(NoteEvent.NoteOn(key.midi, vel))
                    }
                }
            }

            prev.lastZ = sample.z
            prev.lastVelZ = velZ
            prev.lastTimeMs = sample.timestampMs
        }

        val iterator = states.entries.iterator()
        while (iterator.hasNext()) {
            val (id, st) = iterator.next()
            if (id !in seen) {
                st.activeMidi?.let { releaseFinger(id, it, events) }
                iterator.remove()
            }
        }
        return events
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
