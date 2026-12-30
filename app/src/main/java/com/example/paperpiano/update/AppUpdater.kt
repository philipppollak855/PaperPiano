package com.example.paperpiano.update

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.example.paperpiano.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL

data class AvailableUpdate(
    val versionCode: Int,
    val versionName: String,
    val apkUrl: String,
    val apkSizeBytes: Long = 0L,
    val releaseNotes: String = "",
)

sealed interface UpdateUiState {
    data object Idle : UpdateUiState
    data object Checking : UpdateUiState
    data class UpToDate(val currentVersion: String, val currentCode: Int) : UpdateUiState
    data class Available(
        val update: AvailableUpdate,
        val partialDownloadedMb: Float = 0f,
    ) : UpdateUiState
    data class Downloading(
        val update: AvailableUpdate,
        val progress: Int,
        val downloadedMb: Float,
        val totalMb: Float,
    ) : UpdateUiState
    data class NeedsInstallPermission(val update: AvailableUpdate, val apkFile: File) : UpdateUiState
    data class ReadyToInstall(val update: AvailableUpdate, val apkFile: File) : UpdateUiState
    data class Error(val message: String, val fallbackUrl: String? = null) : UpdateUiState
}

/**
 * Modul G: Absturzsichere & fortsetzbare In-App-Update-Funktion über GitHub Releases
 * - Speichert geladene APKs persistent in filesDir/updates/ (überlebt App-Neustart & Android-Prozesskill
 *   beim Aktivieren von "Aus dieser Quelle zulassen"!)
 * - Unterstützt HTTP-Range-Resume (setzt abgebrochene Downloads genau an der letzten Stelle fort)
 * - Prüft bereits fertig geladene APKs beim Start und springt direkt zu "Jetzt installieren"
 * - Fängt ALLE Intent-/FileProvider-/OEM-Fehler ab, damit die App beim Updaten niemals abstürzt
 */
class AppUpdater(private val context: Context) {

    fun currentVersionName(): String = BuildConfig.VERSION_NAME
    fun currentVersionCode(): Int = BuildConfig.VERSION_CODE

    private fun updatesDir(): File = File(context.filesDir, "updates").apply { mkdirs() }

    private fun finalApkFile(versionCode: Int): File =
        File(updatesDir(), "PaperPianoCV-v$versionCode.apk")

    private fun partApkFile(versionCode: Int): File =
        File(updatesDir(), "PaperPianoCV-v$versionCode.apk.part")

    /** Returns an already fully downloaded & verified APK for [versionCode], if present on disk. */
    fun findCompletedApk(versionCode: Int): File? {
        val file = finalApkFile(versionCode)
        return if (isValidApkZip(file)) file else null
    }

    /** Returns how many MB of a partial download already exist for [versionCode]. */
    fun partialDownloadMb(versionCode: Int): Float {
        val part = partApkFile(versionCode)
        return if (part.exists() && part.length() > 0L) part.length() / (1024f * 1024f) else 0f
    }

    private fun cleanupOldUpdateFiles(keepVersionCode: Int) {
        val keepFinal = finalApkFile(keepVersionCode).name
        val keepPart = partApkFile(keepVersionCode).name
        updatesDir().listFiles()?.forEach { f ->
            if (f.name != keepFinal && f.name != keepPart) {
                runCatching { f.delete() }
            }
        }
    }

    suspend fun checkForUpdate(): Result<AvailableUpdate?> = withContext(Dispatchers.IO) {
        runCatching {
            val repo = BuildConfig.GITHUB_REPO.trim()
            if (repo.isEmpty() || !repo.contains("/")) {
                error("Kein GitHub-Repository in dieser Build-Version hinterlegt.")
            }

            val apiUrl = "https://api.github.com/repos/$repo/releases/latest"
            val jsonText = httpGetText(apiUrl)
                ?: error("GitHub-Release konnte nicht abgefragt werden (Internetverbindung prüfen).")
            val release = JSONObject(jsonText)

            val tagName = release.optString("tag_name", "").trim()
            val notes = release.optString("body", "").trim()
            val assets = release.optJSONArray("assets")
                ?: error("Im aktuellen GitHub-Release wurden keine Dateien gefunden.")

            var apkUrl = ""
            var apkSize = 0L
            var versionJsonUrl = ""
            for (i in 0 until assets.length()) {
                val asset = assets.getJSONObject(i)
                val name = asset.optString("name", "")
                val url = asset.optString("browser_download_url", "")
                if (name.endsWith(".apk", ignoreCase = true) && apkUrl.isEmpty()) {
                    apkUrl = url
                    apkSize = asset.optLong("size", 0L)
                } else if (name.equals("version.json", ignoreCase = true)) {
                    versionJsonUrl = url
                }
            }
            if (apkUrl.isEmpty()) {
                error("Kein APK-Download im neuesten Release gefunden.")
            }

            var remoteCode = parseBuildNumberFromTag(tagName)
            var remoteName = tagName.removePrefix("v").ifEmpty { "Neu" }

            if (versionJsonUrl.isNotEmpty()) {
                runCatching {
                    val metaText = httpGetText(versionJsonUrl)
                    if (metaText != null) {
                        val meta = JSONObject(metaText)
                        val metaCode = meta.optInt("versionCode", 0)
                        val metaName = meta.optString("versionName", "")
                        if (metaCode > 0) remoteCode = metaCode
                        if (metaName.isNotEmpty()) remoteName = metaName
                    }
                }
            }

            if (remoteCode > BuildConfig.VERSION_CODE) {
                cleanupOldUpdateFiles(keepVersionCode = remoteCode)
                AvailableUpdate(
                    versionCode = remoteCode,
                    versionName = remoteName,
                    apkUrl = apkUrl,
                    apkSizeBytes = apkSize,
                    releaseNotes = notes,
                )
            } else {
                // Already up to date -> clean any leftover update files
                cleanupOldUpdateFiles(keepVersionCode = -1)
                null
            }
        }
    }

    /**
     * Downloads the APK with HTTP Range Resume into persistent filesDir/updates/.
     * If already downloaded & verified on disk, returns immediately without re-downloading!
     */
    suspend fun downloadApk(
        update: AvailableUpdate,
        onProgress: (progress: Int, downloadedMb: Float, totalMb: Float) -> Unit,
    ): Result<File> = withContext(Dispatchers.IO) {
        runCatching {
            val apkFile = finalApkFile(update.versionCode)
            if (isValidApkZip(apkFile)) {
                val mb = apkFile.length() / (1024f * 1024f)
                onProgress(100, mb, mb)
                return@runCatching apkFile
            }

            cleanupOldUpdateFiles(keepVersionCode = update.versionCode)
            val partFile = partApkFile(update.versionCode)
            var existingBytes = if (partFile.exists()) partFile.length() else 0L
            if (update.apkSizeBytes > 0L && existingBytes >= update.apkSizeBytes) {
                // Partial file already reached target size -> verify or reset
                if (isValidApkZip(partFile)) {
                    partFile.renameTo(apkFile)
                    val mb = apkFile.length() / (1024f * 1024f)
                    onProgress(100, mb, mb)
                    return@runCatching apkFile
                } else {
                    partFile.delete()
                    existingBytes = 0L
                }
            }

            val conn = openFollowedConnection(
                initialUrl = update.apkUrl,
                isBinary = true,
                rangeStartBytes = existingBytes,
            )
            val status = conn.responseCode
            if (status !in 200..299) {
                conn.disconnect()
                // If Range was invalid (416), wipe partial file and retry cleanly once
                if (status == 416 && partFile.exists()) {
                    partFile.delete()
                }
                error("Download fehlgeschlagen (HTTP $status).")
            }

            val isResuming = (status == HttpURLConnection.HTTP_PARTIAL && existingBytes > 0L)
            if (!isResuming && existingBytes > 0L) {
                partFile.delete()
                existingBytes = 0L
            }

            val contentLen = conn.contentLengthLong
            val total = when {
                isResuming && contentLen > 0L -> existingBytes + contentLen
                contentLen > 0L -> contentLen
                else -> update.apkSizeBytes
            }
            val totalMb = if (total > 0L) total / (1024f * 1024f) else 0f

            // Immediately show resumed progress before reading the first new chunk
            if (existingBytes > 0L) {
                val initPct = if (total > 0L) ((existingBytes * 100L) / total).toInt().coerceIn(0, 99) else 0
                onProgress(initPct, existingBytes / (1024f * 1024f), totalMb)
            }

            conn.inputStream.use { input ->
                FileOutputStream(partFile, isResuming).use { output ->
                    val buf = ByteArray(32 * 1024)
                    var downloaded = existingBytes
                    var lastReportMs = 0L
                    while (true) {
                        val read = input.read(buf)
                        if (read <= 0) break
                        output.write(buf, 0, read)
                        downloaded += read
                        val now = System.currentTimeMillis()
                        if (now - lastReportMs >= 220L || (total > 0L && downloaded >= total)) {
                            lastReportMs = now
                            output.flush()
                            val pct = if (total > 0L) ((downloaded * 100L) / total).toInt().coerceIn(0, 100) else 0
                            onProgress(pct, downloaded / (1024f * 1024f), totalMb)
                        }
                    }
                    output.flush()
                }
            }
            conn.disconnect()

            if (!isValidApkZip(partFile)) {
                val bytes = partFile.length()
                partFile.delete()
                error("Heruntergeladene Datei ist beschädigt ($bytes Bytes).")
            }

            if (apkFile.exists()) apkFile.delete()
            if (!partFile.renameTo(apkFile)) {
                partFile.copyTo(apkFile, overwrite = true)
                partFile.delete()
            }
            val finalMb = apkFile.length() / (1024f * 1024f)
            onProgress(100, finalMb, finalMb)
            apkFile
        }
    }

    fun canInstallApks(): Boolean {
        return runCatching {
            Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
                context.packageManager.canRequestPackageInstalls()
        }.getOrDefault(true)
    }

    fun openInstallPermissionSettings(): Result<Unit> = runCatching {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val specific = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${context.packageName}"),
            ).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            val launchedSpecific = runCatching { context.startActivity(specific) }.isSuccess
            if (!launchedSpecific) {
                val fallback = Intent(Settings.ACTION_SECURITY_SETTINGS).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(fallback)
            }
        }
    }

    /**
     * Launches the native Android APK installer safely without ever throwing an uncaught exception.
     */
    fun launchApkInstaller(apkFile: File): Result<Unit> = runCatching {
        if (!apkFile.exists() || !isValidApkZip(apkFile)) {
            error("APK-Datei nicht gefunden oder beschädigt.")
        }
        if (!canInstallApks()) {
            error("Bitte zuerst „Aus dieser Quelle zulassen“ aktivieren.")
        }

        val uri = FileProvider.getUriForFile(
            context,
            "${context.packageName}.fileprovider",
            apkFile,
        )

        val viewIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            clipData = ClipData.newRawUri("PaperPianoCV Update", uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }

        val launchedView = runCatching { context.startActivity(viewIntent) }.isSuccess
        if (!launchedView) {
            @Suppress("DEPRECATION")
            val installIntent = Intent(Intent.ACTION_INSTALL_PACKAGE).apply {
                data = uri
                clipData = ClipData.newRawUri("PaperPianoCV Update", uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(installIntent)
        }
    }

    private fun isValidApkZip(file: File): Boolean {
        if (!file.exists() || file.length() < 100_000L) return false
        return runCatching {
            FileInputStream(file).use { fis ->
                val header = ByteArray(4)
                fis.read(header) == 4 &&
                    header[0] == 0x50.toByte() && // 'P'
                    header[1] == 0x4B.toByte() && // 'K'
                    header[2] == 0x03.toByte() &&
                    header[3] == 0x04.toByte()
            }
        }.getOrDefault(false)
    }

    private fun parseBuildNumberFromTag(tag: String): Int {
        val lastNumber = Regex("(\\d+)\\s*$").find(tag)?.groupValues?.getOrNull(1)
        return lastNumber?.toIntOrNull() ?: 0
    }

    private fun httpGetText(urlStr: String): String? {
        return runCatching {
            val conn = openFollowedConnection(urlStr, isBinary = false, rangeStartBytes = 0L)
            val code = conn.responseCode
            val text = if (code in 200..299) {
                conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            } else {
                null
            }
            conn.disconnect()
            text
        }.getOrNull()
    }

    private fun openFollowedConnection(
        initialUrl: String,
        isBinary: Boolean,
        rangeStartBytes: Long,
    ): HttpURLConnection {
        var currentUrl = initialUrl
        repeat(8) {
            val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 15_000
                readTimeout = 45_000
                instanceFollowRedirects = false
                if (!isBinary && currentUrl.contains("api.github.com")) {
                    setRequestProperty("Accept", "application/vnd.github+json")
                } else if (isBinary) {
                    setRequestProperty("Accept", "application/octet-stream")
                    if (rangeStartBytes > 0L) {
                        setRequestProperty("Range", "bytes=$rangeStartBytes-")
                    }
                }
                setRequestProperty("User-Agent", "PaperPianoCV-Android/${BuildConfig.VERSION_NAME}")
            }
            val code = conn.responseCode
            if (code in 300..399) {
                val loc = conn.getHeaderField("Location")
                conn.disconnect()
                if (!loc.isNullOrEmpty()) {
                    currentUrl = URL(URL(currentUrl), loc).toString()
                    return@repeat
                }
            }
            return conn
        }
        error("Zu viele Weiterleitungen beim Abrufen des Updates.")
    }
}
