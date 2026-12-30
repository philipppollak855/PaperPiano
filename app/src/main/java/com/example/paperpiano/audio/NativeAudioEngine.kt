package com.example.paperpiano.audio

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.net.Uri
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlin.math.abs

data class SoundFontPreset(
    val index: Int,
    val name: String,
    val gmProgram: Int? = null,
)

/**
 * Modul D: Kotlin-Wrapper für NativeAudioEngine (Oboe + TinySoundFont)
 * - Schnellauswahl der 5 GM-Standard-Instrumente (0, 4, 6, 19, 48)
 * - Import beliebiger .sf2-Dateien via Storage Access Framework (ACTION_OPEN_DOCUMENT)
 * - Separates AudioRecord-Monitoring für akustischen Tisch-Tap-Trigger
 */
class NativeAudioEngine {
    companion object {
        init {
            System.loadLibrary("paperpiano_audio")
        }

        val GM_QUICK_PRESETS = listOf(
            SoundFontPreset(0, "Konzertflügel (GM 1)", gmProgram = 0),
            SoundFontPreset(4, "E-Piano (GM 5)", gmProgram = 4),
            SoundFontPreset(6, "Cembalo (GM 7)", gmProgram = 6),
            SoundFontPreset(19, "Kirchenorgel (GM 20)", gmProgram = 19),
            SoundFontPreset(48, "Streicher-Ensemble (GM 49)", gmProgram = 48),
        )
    }

    private external fun nativeStart(): Boolean
    private external fun nativeStop()
    private external fun nativeLoadSoundFont(bytes: ByteArray): Boolean
    private external fun nativeNoteOn(midiNote: Int, velocity: Float)
    private external fun nativeNoteOff(midiNote: Int)
    private external fun nativeSetPreset(presetIndex: Int)
    private external fun nativeSetSustain(enabled: Boolean)
    private external fun nativeSetMasterVolume(volume: Float)
    private external fun nativeSetReverb(wet: Float)
    private external fun nativeGetLatencyMs(): Float
    private external fun nativeGetPresets(): Array<String>

    fun start(): Boolean = nativeStart()
    fun stop() = nativeStop()
    fun noteOn(midi: Int, velocity: Float) = nativeNoteOn(midi, velocity)
    fun noteOff(midi: Int) = nativeNoteOff(midi)
    fun setPreset(index: Int) = nativeSetPreset(index)
    fun setSustain(enabled: Boolean) = nativeSetSustain(enabled)
    fun setMasterVolume(volume: Float) = nativeSetMasterVolume(volume)
    fun setReverb(wet: Float) = nativeSetReverb(wet)
    fun getLatencyMs(): Float = nativeGetLatencyMs()

    fun loadSoundFontFromUri(context: Context, uri: Uri, displayName: String = "custom.sf2"): List<SoundFontPreset>? {
        val bytes = context.contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: return null
        if (!nativeLoadSoundFont(bytes)) return null

        // Persist permanently in internal app storage so Yamaha Grand / Organ stay ready on restart
        val dir = java.io.File(context.filesDir, "soundfonts").apply { mkdirs() }
        val safeName = displayName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
        val target = java.io.File(dir, if (safeName.endsWith(".sf2", true)) safeName else "$safeName.sf2")
        target.writeBytes(bytes)
        context.getSharedPreferences("paperpiano_prefs", Context.MODE_PRIVATE)
            .edit()
            .putString("active_sf2_file", target.name)
            .apply()

        return nativeGetPresets().mapIndexed { idx, name -> SoundFontPreset(idx, name) }
    }

    /**
     * Automatically restores the last imported .sf2 from filesDir/soundfonts/
     * or loads the first bundled .sf2 from assets/soundfonts/ on app startup.
     */
    fun loadPersistedOrBundledSoundFont(context: Context): List<SoundFontPreset>? {
        val prefs = context.getSharedPreferences("paperpiano_prefs", Context.MODE_PRIVATE)
        val dir = java.io.File(context.filesDir, "soundfonts")
        val savedName = prefs.getString("active_sf2_file", null)
        val savedFile = if (savedName != null) java.io.File(dir, savedName) else dir.listFiles()?.firstOrNull { it.extension.equals("sf2", true) }

        if (savedFile != null && savedFile.exists()) {
            val bytes = savedFile.readBytes()
            if (nativeLoadSoundFont(bytes)) {
                return nativeGetPresets().mapIndexed { idx, name -> SoundFontPreset(idx, name) }
            }
        }

        // Fallback: check bundled .sf2 files placed inside app/src/main/assets/soundfonts/
        val assetList = runCatching { context.assets.list("soundfonts") }.getOrNull().orEmpty()
            .filter { it.endsWith(".sf2", ignoreCase = true) }
        val preferredAsset = assetList.firstOrNull { it.contains("GeneralUser", ignoreCase = true) }
            ?: assetList.firstOrNull { it.contains("TimGM6mb", ignoreCase = true) }
            ?: assetList.firstOrNull()
        if (preferredAsset != null) {
            val bytes = context.assets.open("soundfonts/$preferredAsset").use { it.readBytes() }
            if (nativeLoadSoundFont(bytes)) {
                return nativeGetPresets().mapIndexed { idx, name -> SoundFontPreset(idx, name) }
            }
        }
        return null
    }
}

class AcousticTapMonitor {
    @Volatile
    var latestPeak: Float = 0f
        private set

    private var record: AudioRecord? = null
    private var job: Job? = null

    @SuppressLint("MissingPermission")
    fun start(scope: CoroutineScope) {
        stop()
        val sampleRate = 44100
        val minBuf = AudioRecord.getMinBufferSize(
            sampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        )
        val audioRecord = AudioRecord(
            MediaRecorder.AudioSource.UNPROCESSED,
            sampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            minBuf.coerceAtLeast(2048),
        )
        record = audioRecord
        audioRecord.startRecording()

        job = scope.launch(Dispatchers.IO) {
            val buffer = ShortArray(512)
            while (isActive) {
                val read = audioRecord.read(buffer, 0, buffer.size)
                if (read > 0) {
                    var peak = 0
                    for (i in 0 until read) {
                        val v = abs(buffer[i].toInt())
                        if (v > peak) peak = v
                    }
                    latestPeak = (peak / 32768f).coerceIn(0f, 1f)
                }
            }
        }
    }

    fun stop() {
        job?.cancel()
        job = null
        record?.runCatching {
            stop()
            release()
        }
        record = null
        latestPeak = 0f
    }
}
