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
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL

data class AvailableUpdate(
    val versionCode: Int,
    val versionName: String,
    val apkUrl: String,
)

sealed interface UpdateUiState {
    data object Idle : UpdateUiState
    data object Checking : UpdateUiState
    data class Available(val update: AvailableUpdate) : UpdateUiState
    data class Downloading(val versionName: String, val progress: Int) : UpdateUiState
    data class Error(val message: String) : UpdateUiState
}

/**
 * Modul G: Automatische In-App-Update-Funktion über GitHub Releases
 * - Prüft beim App-Start (und auf Wunsch manuell) auf neuere APK-Builds im GitHub-Repository
 * - Lädt die APK direkt in den App-Cache mit Fortschrittsanzeige
 * - Startet danach automatisch den nativen Android-Paketinstaller per FileProvider
 */
class AppUpdater(private val context: Context) {

    suspend fun checkForUpdate(): AvailableUpdate? = withContext(Dispatchers.IO) {
        val repo = BuildConfig.GITHUB_REPO.trim()
        if (repo.isEmpty() || !repo.contains("/")) return@withContext null

        val apiUrl = "https://api.github.com/repos/$repo/releases/latest"
        val jsonText = httpGetText(apiUrl) ?: return@withContext null
        val release = JSONObject(jsonText)

        val tagName = release.optString("tag_name", "").trim()
        val assets = release.optJSONArray("assets") ?: return@withContext null

        var apkUrl = ""
        var versionJsonUrl = ""
        for (i in 0 until assets.length()) {
            val asset = assets.getJSONObject(i)
            val name = asset.optString("name", "")
            val url = asset.optString("browser_download_url", "")
            if (name.endsWith(".apk", ignoreCase = true) && apkUrl.isEmpty()) {
                apkUrl = url
            } else if (name.equals("version.json", ignoreCase = true)) {
                versionJsonUrl = url
            }
        }
        if (apkUrl.isEmpty()) return@withContext null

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
            )
        } else {
            null
        }
    }

    suspend fun downloadAndInstall(
        update: AvailableUpdate,
        onProgress: (Int) -> Unit,
    ): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val updatesDir = File(context.cacheDir, "updates").apply { mkdirs() }
            val apkFile = File(updatesDir, "PaperPianoCV-update.apk")
            if (apkFile.exists()) apkFile.delete()

            val conn = openFollowedConnection(update.apkUrl)
            val total = conn.contentLengthLong
            conn.inputStream.use { input ->
                FileOutputStream(apkFile).use { output ->
                    val buf = ByteArray(16 * 1024)
                    var downloaded = 0L
                    var lastPct = -1
                    while (true) {
                        val read = input.read(buf)
                        if (read <= 0) break
                        output.write(buf, 0, read)
                        downloaded += read
                        if (total > 0L) {
                            val pct = ((downloaded * 100L) / total).toInt().coerceIn(0, 100)
                            if (pct != lastPct) {
                                lastPct = pct
                                onProgress(pct)
                            }
                        }
                    }
                    output.flush()
                }
            }
            conn.disconnect()

            withContext(Dispatchers.Main) {
                launchApkInstaller(apkFile)
            }
        }
    }

    private fun launchApkInstaller(apkFile: File) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !context.packageManager.canRequestPackageInstalls()
        ) {
            val settingsIntent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${context.packageName}"),
            ).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(settingsIntent)
            return
        }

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
    }

    private fun parseBuildNumberFromTag(tag: String): Int {
        val lastNumber = Regex("(\\d+)\\s*$").find(tag)?.groupValues?.getOrNull(1)
        return lastNumber?.toIntOrNull() ?: 0
    }

    private fun httpGetText(urlStr: String): String? {
        return runCatching {
            val conn = openFollowedConnection(urlStr)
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

    private fun openFollowedConnection(initialUrl: String): HttpURLConnection {
        var currentUrl = initialUrl
        repeat(5) {
            val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 10_000
                readTimeout = 20_000
                instanceFollowRedirects = false
                if (currentUrl.contains("api.github.com")) {
                    setRequestProperty("Accept", "application/vnd.github+json")
                }
                setRequestProperty("User-Agent", "PaperPianoCV-Android/${BuildConfig.VERSION_NAME}")
            }
            val code = conn.responseCode
            if (code in 300..399) {
                val loc = conn.getHeaderField("Location")
                conn.disconnect()
                if (!loc.isNullOrEmpty()) {
                    currentUrl = loc
                    return@repeat
                }
            }
            return conn
        }
        throw IllegalStateException("Too many redirects while fetching update")
    }
}
