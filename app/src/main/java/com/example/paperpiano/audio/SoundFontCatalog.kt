package com.example.paperpiano.audio

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

data class CatalogSoundFont(
    val id: String,
    val name: String,
    val fileName: String,
    val sizeLabel: String,
    val license: String,
    val directUrl: String?,
    val infoUrl: String,
    val warning: String? = null,
)

/**
 * Kuratierter SoundFont-Katalog inkl. On-Device-Downloader in filesDir/soundfonts/
 * (Android HttpURLConnection lädt ohne CORS-Einschränkungen direkt in den dauerhaften App-Speicher).
 */
object SoundFontCatalog {
    val ITEMS = listOf(
        CatalogSoundFont(
            id = "timgm6mb",
            name = "TimGM6mb.sf2 (Basis-GM)",
            fileName = "TimGM6mb.sf2",
            sizeLabel = "6 MB",
            license = "GPL",
            directUrl = "https://raw.githubusercontent.com/craffel/pretty-midi/main/TimGM6mb.sf2",
            infoUrl = "https://musical-artifacts.com/artifacts/1230",
        ),
        CatalogSoundFont(
            id = "generaluser-gs-144",
            name = "GeneralUser GS SoftSynth v1.44",
            fileName = "GeneralUser_GS_SoftSynth_v1.44.sf2",
            sizeLabel = "31 MB",
            license = "GeneralUser GS License v2.0",
            directUrl = "https://raw.githubusercontent.com/ibireme/SF2Piano/master/TestSF2/GeneralUser_GS_SoftSynth_v1.44.sf2",
            infoUrl = "https://schristiancollins.com/generaluser.php",
        ),
        CatalogSoundFont(
            id = "freepats-pipe-organ",
            name = "FreePats Pipe Organ (Aeolus)",
            fileName = "FreePats_PipeOrgan.sf2",
            sizeLabel = "13 MiB",
            license = "CC0 1.0",
            directUrl = null,
            infoUrl = "https://freepats.zenvoid.org/Organ/pipe-organ.html",
        ),
        CatalogSoundFont(
            id = "polyphone-pipe-organ",
            name = "Pipe Organ Samples v1.1",
            fileName = "Pipe_Organ_Samples_v1.1.sf2",
            sizeLabel = "1,29 MB",
            license = "Public Domain",
            directUrl = null,
            infoUrl = "https://www.polyphone.io/o/soundfonts/categories/organs",
        ),
        CatalogSoundFont(
            id = "fluidr3-gm",
            name = "FluidR3_GM.sf2",
            fileName = "FluidR3_GM.sf2",
            sizeLabel = "142 MB",
            license = "MIT",
            directUrl = null,
            infoUrl = "https://github.com/pianobooster/fluid-soundfont",
        ),
        CatalogSoundFont(
            id = "musescore-general",
            name = "MuseScore_General.sf2",
            fileName = "MuseScore_General.sf2",
            sizeLabel = "206 MB",
            license = "MIT",
            directUrl = "https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf2",
            infoUrl = "https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/",
            warning = "Unbedingt .sf2 laden, nicht .sf3.",
        ),
        CatalogSoundFont(
            id = "salamander-grand",
            name = "Salamander Grand Piano",
            fileName = "SalamanderGrandPiano.sf2",
            sizeLabel = "1,27 GB",
            license = "CC BY 3.0",
            directUrl = null,
            infoUrl = "https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html",
            warning = "Als Gesamtpaket meist zu groß für Smartphone-RAM.",
        ),
    )

    suspend fun downloadToAppStorage(
        context: Context,
        item: CatalogSoundFont,
        onProgress: (Float) -> Unit = {},
    ): File? = withContext(Dispatchers.IO) {
        val urlStr = item.directUrl ?: return@withContext null
        val dir = File(context.filesDir, "soundfonts").apply { mkdirs() }
        val target = File(dir, item.fileName)
        val temp = File(dir, "${item.fileName}.part")

        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            instanceFollowRedirects = true
            connectTimeout = 15_000
            readTimeout = 30_000
        }
        try {
            if (conn.responseCode !in 200..299) return@withContext null
            val total = conn.contentLengthLong.coerceAtLeast(1L)
            var downloaded = 0L
            conn.inputStream.use { input ->
                temp.outputStream().use { output ->
                    val buf = ByteArray(16 * 1024)
                    while (true) {
                        val read = input.read(buf)
                        if (read <= 0) break
                        output.write(buf, 0, read)
                        downloaded += read
                        onProgress((downloaded.toFloat() / total.toFloat()).coerceIn(0f, 1f))
                    }
                }
            }
            if (target.exists()) target.delete()
            temp.renameTo(target)
            target
        } catch (_: Throwable) {
            temp.delete()
            null
        } finally {
            conn.disconnect()
        }
    }
}
