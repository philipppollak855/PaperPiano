package com.example.paperpiano.audio

import android.annotation.SuppressLint
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.math.abs

data class SoundFontPreset(
    val index: Int,
    val name: String,
    val gmProgram: Int? = null,
)

data class InstalledSoundFont(
    val id: String,
    val fileName: String,
    val sourceLabel: String,
    val sizeBytes: Long,
    val assetPath: String? = null,
    val localFile: File? = null,
    val mediaStoreUri: Uri? = null,
)

/**
 * Modul D: Kotlin-Wrapper für NativeAudioEngine (Oboe + TinySoundFont)
 * - Schnellauswahl & vollständige Preset-Liste aus dem geladenen SoundFont (.sf2)
 * - Persistenter .sf2-Speicher in filesDir/soundfonts/ PLUS automatisches Backup in
 *   Downloads/PaperPianoCV/ (MediaStore API 29+, ohne Speicher-Berechtigung!) ->
 *   überlebt sowohl In-Place-Updates als auch eine komplette Neuinstallation!
 * - Separates AudioRecord-Monitoring für akustischen Tisch-Tap-Trigger
 */
class NativeAudioEngine {
    companion object {
        init {
            System.loadLibrary("paperpiano_audio")
        }

        private const val PREFS_NAME = "paperpiano_prefs"
        private const val KEY_ACTIVE_SF2 = "active_sf2_file"
        private const val BACKUP_SUBDIR = "PaperPianoCV"

        val GM_QUICK_PRESETS = listOf(
            SoundFontPreset(0, "Konzertflügel (GM 1)", gmProgram = 0),
            SoundFontPreset(4, "E-Piano (GM 5)", gmProgram = 4),
            SoundFontPreset(6, "Cembalo (GM 7)", gmProgram = 6),
            SoundFontPreset(19, "Kirchenorgel (GM 20)", gmProgram = 19),
            SoundFontPreset(48, "Streicher-Ensemble (GM 49)", gmProgram = 48),
        )
    }

    var activeSoundFontName: String = "Standard-Synth"
        private set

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

    fun loadSoundFontFromUri(context: Context, uri: Uri, displayName: String? = null): List<SoundFontPreset>? {
        val resolvedName = displayName ?: queryDisplayName(context, uri) ?: "custom.sf2"
        val bytes = context.contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: return null
        return loadAndPersistSoundFontBytes(context, bytes, resolvedName, mirrorToDownloads = true)
    }

    fun loadAndPersistSoundFontBytes(
        context: Context,
        bytes: ByteArray,
        displayName: String,
        mirrorToDownloads: Boolean = true,
    ): List<SoundFontPreset>? {
        if (!nativeLoadSoundFont(bytes)) return null

        val dir = File(context.filesDir, "soundfonts").apply { mkdirs() }
        val safeName = sanitizeSf2FileName(displayName)
        val target = File(dir, safeName)
        target.writeBytes(bytes)

        // Mirror into shared Downloads/PaperPianoCV/ so user's SF2s survive even a full uninstall + reinstall!
        if (mirrorToDownloads) {
            runCatching { mirrorSf2ToSharedDownloads(context, safeName, bytes) }
        }

        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_ACTIVE_SF2, target.name)
            .apply()
        activeSoundFontName = target.name

        return nativeGetPresets().mapIndexed { idx, name -> SoundFontPreset(idx, name) }
    }

    suspend fun downloadAndLoadSoundFont(
        context: Context,
        url: String,
        fileName: String,
        onProgress: (Int) -> Unit,
    ): List<SoundFontPreset>? = withContext(Dispatchers.IO) {
        runCatching {
            val conn = (URL(url).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 15_000
                readTimeout = 45_000
                instanceFollowRedirects = true
                setRequestProperty("User-Agent", "PaperPianoCV-Android")
            }
            if (conn.responseCode !in 200..299) {
                conn.disconnect()
                return@withContext null
            }
            val total = conn.contentLengthLong
            val out = ByteArrayOutputStream()
            conn.inputStream.use { input ->
                val buf = ByteArray(32 * 1024)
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
            loadAndPersistSoundFontBytes(context, out.toByteArray(), fileName, mirrorToDownloads = true)
        }.getOrNull()
    }

    /**
     * Lists ALL ready-to-use SF2 banks from:
     * 1) Internal app storage (filesDir/soundfonts/)
     * 2) Shared Downloads/PaperPianoCV/ backup (survives full reinstall!)
     * 3) Bundled APK assets (GeneralUser GS, TimGM6mb)
     */
    fun listAvailableSoundFonts(context: Context): List<InstalledSoundFont> {
        val result = ArrayList<InstalledSoundFont>()
        val seenLower = HashSet<String>()

        // 1. Internal storage
        val internalDir = File(context.filesDir, "soundfonts")
        internalDir.listFiles()
            ?.filter { it.isFile && it.extension.equals("sf2", ignoreCase = true) }
            ?.sortedBy { it.name.lowercase() }
            ?.forEach { file ->
                if (seenLower.add(file.name.lowercase())) {
                    result.add(
                        InstalledSoundFont(
                            id = "internal:${file.name}",
                            fileName = file.name,
                            sourceLabel = "Gespeichert",
                            sizeBytes = file.length(),
                            localFile = file,
                        )
                    )
                }
            }

        // 2. Shared Downloads/PaperPianoCV/ backup (survives uninstall & reinstall!)
        findSharedDownloadsSf2s(context).forEach { shared ->
            if (seenLower.add(shared.fileName.lowercase())) {
                result.add(shared)
            }
        }

        // 3. Bundled APK assets
        val assetList = runCatching { context.assets.list("soundfonts") }.getOrNull().orEmpty()
            .filter { it.endsWith(".sf2", ignoreCase = true) }
            .sorted()
        for (asset in assetList) {
            if (seenLower.add(asset.lowercase())) {
                val size = runCatching { context.assets.openFd("soundfonts/$asset").use { it.length } }
                    .getOrDefault(0L)
                result.add(
                    InstalledSoundFont(
                        id = "asset:$asset",
                        fileName = asset,
                        sourceLabel = "In App enthalten",
                        sizeBytes = size,
                        assetPath = "soundfonts/$asset",
                    )
                )
            }
        }

        return result
    }

    fun loadInstalledSoundFont(context: Context, bank: InstalledSoundFont): List<SoundFontPreset>? {
        val bytes = when {
            bank.localFile != null && bank.localFile.exists() -> bank.localFile.readBytes()
            bank.mediaStoreUri != null -> context.contentResolver.openInputStream(bank.mediaStoreUri)?.use { it.readBytes() }
            bank.assetPath != null -> context.assets.open(bank.assetPath).use { it.readBytes() }
            else -> null
        } ?: return null

        if (!nativeLoadSoundFont(bytes)) return null

        // If loaded from shared Downloads backup after reinstall, cache locally in filesDir too
        if (bank.mediaStoreUri != null) {
            val dir = File(context.filesDir, "soundfonts").apply { mkdirs() }
            File(dir, sanitizeSf2FileName(bank.fileName)).writeBytes(bytes)
        }

        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_ACTIVE_SF2, bank.fileName)
            .apply()
        activeSoundFontName = bank.fileName

        return nativeGetPresets().mapIndexed { idx, name -> SoundFontPreset(idx, name) }
    }

    /**
     * Startup restore order:
     * 1) Last active .sf2 in internal filesDir/soundfonts/
     * 2) Any user .sf2 backed up in shared Downloads/PaperPianoCV/ (auto-recovers after reinstall!)
     * 3) Bundled GeneralUser GS / TimGM6mb in assets/soundfonts/
     */
    fun loadPersistedOrBundledSoundFont(context: Context): List<SoundFontPreset>? {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val savedName = prefs.getString(KEY_ACTIVE_SF2, null)
        val allBanks = listAvailableSoundFonts(context)

        // 1. Exact previously active bank
        if (savedName != null) {
            allBanks.firstOrNull { it.fileName.equals(savedName, ignoreCase = true) }?.let { match ->
                loadInstalledSoundFont(context, match)?.let { return it }
            }
        }

        // 2. Any user-saved or Downloads-backed-up SF2 (recovered seamlessly after reinstall!)
        allBanks.firstOrNull { it.assetPath == null }?.let { userBank ->
            loadInstalledSoundFont(context, userBank)?.let { return it }
        }

        // 3. Preferred bundled asset
        val bundled = allBanks.filter { it.assetPath != null }
        val preferred = bundled.firstOrNull { it.fileName.contains("GeneralUser", ignoreCase = true) }
            ?: bundled.firstOrNull { it.fileName.contains("TimGM6mb", ignoreCase = true) }
            ?: bundled.firstOrNull()
        if (preferred != null) {
            loadInstalledSoundFont(context, preferred)?.let { return it }
        }
        return null
    }

    private fun sanitizeSf2FileName(name: String): String {
        val clean = name.substringAfterLast('/').replace(Regex("[^a-zA-Z0-9._-]"), "_").ifBlank { "custom.sf2" }
        return if (clean.endsWith(".sf2", ignoreCase = true)) clean else "$clean.sf2"
    }

    private fun queryDisplayName(context: Context, uri: Uri): String? {
        return runCatching {
            context.contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
        }.getOrNull()
    }

    private fun mirrorSf2ToSharedDownloads(context: Context, fileName: String, bytes: ByteArray) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
        val resolver = context.contentResolver
        val relPath = "${Environment.DIRECTORY_DOWNLOADS}/$BACKUP_SUBDIR/"

        // Remove older copy with identical display name so we don't create duplicates like foo (1).sf2
        resolver.delete(
            MediaStore.Downloads.EXTERNAL_CONTENT_URI,
            "${MediaStore.MediaColumns.DISPLAY_NAME} = ? AND ${MediaStore.MediaColumns.RELATIVE_PATH} = ?",
            arrayOf(fileName, relPath),
        )

        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, fileName)
            put(MediaStore.MediaColumns.MIME_TYPE, "application/octet-stream")
            put(MediaStore.MediaColumns.RELATIVE_PATH, relPath)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return
        resolver.openOutputStream(uri)?.use { it.write(bytes) }
        values.clear()
        values.put(MediaStore.MediaColumns.IS_PENDING, 0)
        resolver.update(uri, values, null, null)
    }

    private fun findSharedDownloadsSf2s(context: Context): List<InstalledSoundFont> {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return emptyList()
        val found = ArrayList<InstalledSoundFont>()
        val relPath = "${Environment.DIRECTORY_DOWNLOADS}/$BACKUP_SUBDIR/"
        val projection = arrayOf(
            MediaStore.Downloads._ID,
            MediaStore.MediaColumns.DISPLAY_NAME,
            MediaStore.MediaColumns.SIZE,
        )
        runCatching {
            context.contentResolver.query(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                projection,
                "${MediaStore.MediaColumns.RELATIVE_PATH} = ?",
                arrayOf(relPath),
                "${MediaStore.MediaColumns.DATE_MODIFIED} DESC",
            )?.use { cursor ->
                val idCol = cursor.getColumnIndexOrThrow(MediaStore.Downloads._ID)
                val nameCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DISPLAY_NAME)
                val sizeCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.SIZE)
                while (cursor.moveToNext()) {
                    val name = cursor.getString(nameCol) ?: continue
                    if (!name.endsWith(".sf2", ignoreCase = true)) continue
                    val id = cursor.getLong(idCol)
                    val size = cursor.getLong(sizeCol)
                    val uri = ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, id)
                    found.add(
                        InstalledSoundFont(
                            id = "shared:$id",
                            fileName = name,
                            sourceLabel = "Downloads-Backup",
                            sizeBytes = size,
                            mediaStoreUri = uri,
                        )
                    )
                }
            }
        }
        return found
    }
}

data class AcousticTapEvent(
    val strength: Float,
    val timestampMs: Long,
)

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

    fun recentTapStrength(nowMs: Long, windowMs: Long = 65L): Float {
        return if (nowMs - heldTapTimestampMs <= windowMs) heldTapStrength else 0f
    }

    fun recentTapEvent(nowMs: Long, windowMs: Long = 65L): AcousticTapEvent? {
        val ts = heldTapTimestampMs
        val str = heldTapStrength
        return if (ts > 0L && str > 0f && nowMs - ts <= windowMs) {
            AcousticTapEvent(str, ts)
        } else {
            null
        }
    }

    fun consumeTap() {
        heldTapStrength = 0f
        heldTapTimestampMs = 0L
        suppressUntilMs = System.currentTimeMillis() + 35L
    }

    @SuppressLint("MissingPermission")
    fun start(scope: CoroutineScope) {
        stop()
        val sampleRate = 44100
        val minBuf = AudioRecord.getMinBufferSize(
            sampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        ).coerceAtLeast(1024)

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
            // 128 samples @ 44.1 kHz = 2.9 ms ultra-low-latency tap timestamping!
            val buffer = ShortArray(128)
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
                        val diff = abs(s - prevSample)
                        if (diff > highFreqEnergy) highFreqEnergy = diff
                        prevSample = s
                    }

                    val transientScore = (peak * 0.50f + highFreqEnergy * 0.50f).coerceIn(0f, 1f)
                    latestPeak = transientScore

                    val nowMs = System.currentTimeMillis()
                    val isSharpTap = transientScore > (noiseFloor * 2.35f + 0.022f)
                    if (isSharpTap && nowMs >= suppressUntilMs) {
                        val normalizedTap = ((transientScore - noiseFloor) * 2.3f).coerceIn(0f, 1f)
                        if (normalizedTap > heldTapStrength || nowMs - heldTapTimestampMs > 48L) {
                            heldTapStrength = normalizedTap
                            heldTapTimestampMs = nowMs
                        }
                    }

                    val alpha = if (transientScore < noiseFloor) 0.14f else 0.02f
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
