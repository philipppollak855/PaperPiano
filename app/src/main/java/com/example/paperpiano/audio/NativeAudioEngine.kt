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
        return loadAndPersistSoundFontBytes(context, bytes, displayName)
    }

    fun loadAndPersistSoundFontBytes(
        context: Context,
        bytes: ByteArray,
        displayName: String,
    ): List<SoundFontPreset>? {
        if (!nativeLoadSoundFont(bytes)) return null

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

    suspend fun downloadAndLoadSoundFont(
        context: Context,
        url: String,
        fileName: String,
        onProgress: (Int) -> Unit,
    ): List<SoundFontPreset>? = kotlinx.coroutines.withContext(Dispatchers.IO) {
        runCatching {
            val conn = (java.net.URL(url).openConnection() as java.net.HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 12_000
                readTimeout = 30_000
                instanceFollowRedirects = true
                setRequestProperty("User-Agent", "PaperPianoCV-Android")
            }
            if (conn.responseCode !in 200..299) {
                conn.disconnect()
                return@withContext null
            }
            val total = conn.contentLengthLong
            val out = java.io.ByteArrayOutputStream()
            conn.inputStream.use { input ->
                val buf = ByteArray(16 * 1024)
                var downloaded = 0L
                var lastPct = -1
                while (true) {
                    val read = input.read(buf)
                    if (read <= 0) break
                    out.write(buf, 0, read)
                    downloaded += read
                    if (total > 0L) {
                        val pct = ((downloaded * 100L) / total).toInt().coerceIn(0, 100)
                        if (pct != lastPct) {
                            lastPct = pct
                            onProgress(pct)
                        }
                    }
                }
            }
            conn.disconnect()
            loadAndPersistSoundFontBytes(context, out.toByteArray(), fileName)
        }.getOrNull()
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

    @Volatile
    private var heldTapStrength: Float = 0f

    @Volatile
    private var heldTapTimestampMs: Long = 0L

    @Volatile
    private var suppressUntilMs: Long = 0L

    private var record: AudioRecord? = null
    private var job: Job? = null

    /** Returns the strongest percussive desk-tap transient heard in the last [windowMs] ms. */
    fun recentTapStrength(nowMs: Long, windowMs: Long = 80L): Float {
        return if (nowMs - heldTapTimestampMs <= windowMs) heldTapStrength else 0f
    }

    /** Consumes the current acoustic tap once a note has been triggered to prevent multi-frame retriggers. */
    fun consumeTap() {
        heldTapStrength = 0f
        heldTapTimestampMs = 0L
        suppressUntilMs = System.currentTimeMillis() + 55L
    }

    @SuppressLint("MissingPermission")
    fun start(scope: CoroutineScope) {
        stop()
        val sampleRate = 44100
        val minBuf = AudioRecord.getMinBufferSize(
            sampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        ).coerceAtLeast(2048)

        // Try VOICE_RECOGNITION (low AGC) first, then standard MIC, then UNPROCESSED
        val sources = intArrayOf(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            MediaRecorder.AudioSource.MIC,
            MediaRecorder.AudioSource.UNPROCESSED,
        )
        var created: AudioRecord? = null
        for (src in sources) {
            val candidate = runCatching {
                AudioRecord(
                    src,
                    sampleRate,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    minBuf,
                )
            }.getOrNull()
            if (candidate != null && candidate.state == AudioRecord.STATE_INITIALIZED) {
                created = candidate
                break
            } else {
                candidate?.release()
            }
        }
        val audioRecord = created ?: return
        record = audioRecord

        try {
            audioRecord.startRecording()
        } catch (_: Exception) {
            stop()
            return
        }

        job = scope.launch(Dispatchers.IO) {
            val buffer = ShortArray(256) // ~5.8ms crisp transient window
            var noiseFloor = 0.015f
            var prevSample = 0f
            while (isActive) {
                val read = audioRecord.read(buffer, 0, buffer.size)
                if (read > 0) {
                    var peak = 0f
                    var highFreqEnergy = 0f
                    for (i in 0 until read) {
                        val s = buffer[i] / 32768f
                        val absS = abs(s)
                        if (absS > peak) peak = absS
                        // 1st-order high-pass difference accentuates crisp percussive finger taps over warm piano tones
                        val diff = abs(s - prevSample)
                        if (diff > highFreqEnergy) highFreqEnergy = diff
                        prevSample = s
                    }

                    val transientScore = (peak * 0.55f + highFreqEnergy * 0.45f).coerceIn(0f, 1f)
                    latestPeak = transientScore

                    // Detect sharp onset above adaptive room/speaker noise floor
                    val nowMs = System.currentTimeMillis()
                    val isSharpTap = transientScore > (noiseFloor * 2.4f + 0.025f)
                    if (isSharpTap && nowMs >= suppressUntilMs) {
                        val normalizedTap = ((transientScore - noiseFloor) * 2.2f).coerceIn(0f, 1f)
                        if (normalizedTap > heldTapStrength || nowMs - heldTapTimestampMs > 65L) {
                            heldTapStrength = normalizedTap
                            heldTapTimestampMs = nowMs
                        }
                    }

                    // Slowly adapt noise floor (fast decay, slow rise so sudden taps stand out)
                    val alpha = if (transientScore < noiseFloor) 0.12f else 0.018f
                    noiseFloor = (noiseFloor * (1f - alpha) + transientScore * alpha).coerceIn(0.008f, 0.35f)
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
        heldTapStrength = 0f
        heldTapTimestampMs = 0L
    }
}
