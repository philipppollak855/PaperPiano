package com.example.paperpiano.update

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
    data class Available(val update: AvailableUpdate) : UpdateUiState
    data class Downloading(
        val update: AvailableUpdate,
        val progress: Int,
        val downloadedMb: Float,
        val totalMb: Float,
    ) : UpdateUiState
    data class NeedsInstallPermission(val update: AvailableUpdate, val apkFile: File) : UpdateUiState
    data class ReadyToInstall(val update: AvailableUpdate, val apkFile: File) : UpdateUiState
    data class Error(val message: String) : UpdateUiState
}

/**
 * Modul G: Zuverlässige In-App-Update-Funktion über GitHub Releases
 * - Prüft beim App-Start und im Update-Dialog auf neuere APK-Builds
 * - Lädt mit HTTP-Statusprüfung, Redirect-Verfolgung & PK/ZIP-Integritätscheck herunter
 * - Prüft vorab canRequestPackageInstalls(), öffnet ggf. direkt die Erlaubnis-Einstellung
 *   und startet den Installer nach Rückkehr automatisch
 */
class AppUpdater(private val context: Context) {

    fun currentVersionName(): String = BuildConfig.VERSION_NAME
    fun currentVersionCode(): Int = BuildConfig.VERSION_CODE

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
                AvailableUpdate(
                    versionCode = remoteCode,
                    versionName = remoteName,
                    apkUrl = apkUrl,
                    apkSizeBytes = apkSize,
                    releaseNotes = notes,
                )
            } else {
                null
            }
        }
    }

    suspend fun downloadApk(
        update: AvailableUpdate,
        onProgress: (progress: Int, downloadedMb: Float, totalMb: Float) -> Unit,
    ): Result<File> = withContext(Dispatchers.IO) {
        runCatching {
            val updatesDir = File(context.cacheDir, "updates").apply { mkdirs() }
            val tempFile = File(updatesDir, "PaperPianoCV-update.apk.tmp")
            val apkFile = File(updatesDir, "PaperPianoCV-update.apk")
            if (tempFile.exists()) tempFile.delete()
            if (apkFile.exists()) apkFile.delete()

            val conn = openFollowedConnection(update.apkUrl, isBinary = true)
            val status = conn.responseCode
            if (status !in 200..299) {
                conn.disconnect()
                error("Download fehlgeschlagen (HTTP $status).")
            }

            val total = conn.contentLengthLong.takeIf { it > 0L } ?: update.apkSizeBytes
            val totalMb = if (total > 0L) total / (1024f * 1024f) else 0f

            conn.inputStream.use { input ->
                FileOutputStream(tempFile).use { output ->
                    val buf = ByteArray(32 * 1024)
                    var downloaded = 0L
                    var lastReportMs = 0L
                    while (true) {
                        val read = input.read(buf)
                        if (read <= 0) break
                        output.write(buf, 0, read)
                        downloaded += read
                        val now = System.currentTimeMillis()
                        if (now - lastReportMs >= 80L || (total > 0L && downloaded >= total)) {
                            lastReportMs = now
                            val pct = if (total > 0L) ((downloaded * 100L) / total).toInt().coerceIn(0, 100) else 0
                            onProgress(pct, downloaded / (1024f * 1024f), totalMb)
                        }
                    }
                    output.flush()
                }
            }
            conn.disconnect()

            if (!isValidApkZip(tempFile)) {
                tempFile.delete()
                error("Heruntergeladene Datei ist keine gültige APK (${tempFile.length()} Bytes).")
            }

            if (!tempFile.renameTo(apkFile)) {
                tempFile.copyTo(apkFile, overwrite = true)
                tempFile.delete()
            }
            apkFile
        }
    }

    fun canInstallApks(): Boolean {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
            context.packageManager.canRequestPackageInstalls()
    }

    fun openInstallPermissionSettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val intent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${context.packageName}"),
            ).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
        }
    }

    /**
     * Launches the native Android APK installer.
     * Returns true if launched, or false if the user must first grant "Install unknown apps".
     */
    fun launchApkInstaller(apkFile: File): Boolean {
        if (!apkFile.exists() || !isValidApkZip(apkFile)) return false
        if (!canInstallApks()) return false

        val uri = FileProvider.getUriForFile(
            context,
            "${context.packageName}.fileprovider",
            apkFile,
        )
        val installIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(installIntent)
        return true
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
            val conn = openFollowedConnection(urlStr, isBinary = false)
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

    private fun openFollowedConnection(initialUrl: String, isBinary: Boolean): HttpURLConnection {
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
