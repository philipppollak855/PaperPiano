package com.example.paperpiano.audio

enum class Sf2Category(val label: String) {
    ALL("Alle"),
    PIANO("Klavier"),
    EPIANO("E-Piano"),
    ORGAN("Orgel"),
    STRINGS("Streicher"),
    GUITAR("Gitarre"),
    BRASS("Bläser"),
    SYNTH("Synth"),
    GM("GM-Bänke"),
}

data class Sf2CatalogItem(
    val id: String,
    val category: Sf2Category,
    val name: String,
    val fileName: String,
    val instruments: String,
    val sizeLabel: String,
    val license: String,
    val sourceUrl: String,
    val directSf2Url: String? = null,
)

/**
 * Modul D2: Kuratierter SF2-Katalog nach Instrumenten-Kategorie mit Direkt-Downloads & Quellen-Links
 * - Direkt-URLs lassen sich mit 1 Tipp direkt in die Android-App laden und sofort spielen
 * - Portal-Links (FreePats, Polyphone.io, Musical Artifacts) öffnen die passende Instrumenten-Seite im Browser
 */
object SoundFontCatalog {
    val ITEMS: List<Sf2CatalogItem> = listOf(
        // Klavier & Flügel
        Sf2CatalogItem(
            id = "ydp-grand",
            category = Sf2Category.PIANO,
            name = "YDP Grand Piano (FreePats)",
            fileName = "YDP-GrandPiano.sf2",
            instruments = "Yamaha Disklavier Konzertflügel",
            sizeLabel = "~46 MB",
            license = "CC0",
            sourceUrl = "https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html",
        ),
        Sf2CatalogItem(
            id = "upright-kw",
            category = Sf2Category.PIANO,
            name = "Upright Piano KW (Kawai)",
            fileName = "UprightPianoKW.sf2",
            instruments = "Akustisches Kawai-Klavier",
            sizeLabel = "~31 MB",
            license = "CC0",
            sourceUrl = "https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html",
        ),
        Sf2CatalogItem(
            id = "polyphone-pianos",
            category = Sf2Category.PIANO,
            name = "Polyphone Klavier- & Flügel-Katalog",
            fileName = "Polyphone_Pianos.sf2",
            instruments = "Steinway · Yamaha · Bösendorfer · Honky-Tonk",
            sizeLabel = "2–120 MB",
            license = "CC / PD",
            sourceUrl = "https://www.polyphone.io/o/soundfonts/categories/pianos",
        ),

        // E-Piano & Keys
        Sf2CatalogItem(
            id = "freepats-epiano",
            category = Sf2Category.EPIANO,
            name = "FreePats Electric Piano & DX7",
            fileName = "FreePats_ElectricPiano.sf2",
            instruments = "Rhodes · Yamaha DX7 FM · Vintage Keys",
            sizeLabel = "~12 MB",
            license = "CC0",
            sourceUrl = "https://freepats.zenvoid.org/Piano/electric-piano.html",
        ),
        Sf2CatalogItem(
            id = "polyphone-epianos",
            category = Sf2Category.EPIANO,
            name = "Polyphone Rhodes & Wurlitzer",
            fileName = "Polyphone_EPianos.sf2",
            instruments = "Fender Rhodes · Wurlitzer 200A · Clavinet",
            sizeLabel = "3–45 MB",
            license = "CC / PD",
            sourceUrl = "https://www.polyphone.io/o/soundfonts/categories/electric-pianos",
        ),
        Sf2CatalogItem(
            id = "ma-epiano",
            category = Sf2Category.EPIANO,
            name = "Musical Artifacts – E-Piano SF2",
            fileName = "MusicalArtifacts_EPiano.sf2",
            instruments = "FM-Pianos · Neo-Soul & Lo-Fi Keys",
            sizeLabel = "1–50 MB",
            license = "Offen",
            sourceUrl = "https://musical-artifacts.com/artifacts?formats=sf2&tags=electric+piano",
        ),

        // Orgel & Cembalo
        Sf2CatalogItem(
            id = "freepats-pipe-organ",
            category = Sf2Category.ORGAN,
            name = "FreePats Kirchenorgel (Aeolus)",
            fileName = "FreePats_PipeOrgan.sf2",
            instruments = "Klassische Pfeifenorgel",
            sizeLabel = "13 MB",
            license = "CC0",
            sourceUrl = "https://freepats.zenvoid.org/Organ/pipe-organ.html",
        ),
        Sf2CatalogItem(
            id = "freepats-hammond",
            category = Sf2Category.ORGAN,
            name = "FreePats Hammond-Orgel (setBfree)",
            fileName = "FreePats_ElectricOrgan.sf2",
            instruments = "Hammond B3 · Jazz-, Blues- & Rock-Orgel",
            sizeLabel = "~10 MB",
            license = "CC0",
            sourceUrl = "https://freepats.zenvoid.org/Organ/electric-organ.html",
        ),
        Sf2CatalogItem(
            id = "polyphone-organs",
            category = Sf2Category.ORGAN,
            name = "Polyphone Orgel-Katalog",
            fileName = "Polyphone_Organs.sf2",
            instruments = "Kirchen-, Flöten- & Theaterorgel (ab 1,3 MB)",
            sizeLabel = "1,3–35 MB",
            license = "CC / PD",
            sourceUrl = "https://www.polyphone.io/o/soundfonts/categories/organs",
        ),
        Sf2CatalogItem(
            id = "ma-harpsichord",
            category = Sf2Category.ORGAN,
            name = "Musical Artifacts – Cembalo SF2",
            fileName = "Harpsichord.sf2",
            instruments = "Barock-Cembalo & Spinett",
            sizeLabel = "2–25 MB",
            license = "Offen",
            sourceUrl = "https://musical-artifacts.com/artifacts?formats=sf2&tags=harpsichord",
        ),

        // Streicher & Orchester
        Sf2CatalogItem(
            id = "freepats-strings",
            category = Sf2Category.STRINGS,
            name = "FreePats Orchestral Strings",
            fileName = "FreePats_Strings.sf2",
            instruments = "Violine · Bratsche · Cello · Ensemble",
            sizeLabel = "~25 MB",
            license = "CC0",
            sourceUrl = "https://freepats.zenvoid.org/Strings/strings.html",
        ),
        Sf2CatalogItem(
            id = "polyphone-strings",
            category = Sf2Category.STRINGS,
            name = "Polyphone Streicher-Katalog",
            fileName = "Polyphone_Strings.sf2",
            instruments = "Orchester · Solo-Violine · Pizzicato",
            sizeLabel = "4–80 MB",
            license = "CC / PD",
            sourceUrl = "https://www.polyphone.io/o/soundfonts/categories/strings",
        ),

        // Gitarre & Harfe
        Sf2CatalogItem(
            id = "freepats-guitar",
            category = Sf2Category.GUITAR,
            name = "FreePats Spanische Konzertgitarre",
            fileName = "SpanishClassicalGuitar.sf2",
            instruments = "Klassische Nylon-Gitarre",
            sizeLabel = "~18 MB",
            license = "CC0",
            sourceUrl = "https://freepats.zenvoid.org/Guitar/acoustic-guitar.html",
        ),
        Sf2CatalogItem(
            id = "polyphone-guitars",
            category = Sf2Category.GUITAR,
            name = "Polyphone Gitarren & Harfe",
            fileName = "Polyphone_Guitars.sf2",
            instruments = "Akustik · E-Gitarre · Bass · Konzertharfe",
            sizeLabel = "2–40 MB",
            license = "CC / PD",
            sourceUrl = "https://www.polyphone.io/o/soundfonts/categories/guitars",
        ),

        // Bläser & Holzbläser
        Sf2CatalogItem(
            id = "polyphone-brass",
            category = Sf2Category.BRASS,
            name = "Polyphone Blechbläser (Brass)",
            fileName = "Polyphone_Brass.sf2",
            instruments = "Trompete · Waldhorn · Posaune · Brass",
            sizeLabel = "3–45 MB",
            license = "CC / PD",
            sourceUrl = "https://www.polyphone.io/o/soundfonts/categories/brass",
        ),
        Sf2CatalogItem(
            id = "polyphone-woodwinds",
            category = Sf2Category.BRASS,
            name = "Polyphone Holzbläser & Saxophon",
            fileName = "Polyphone_Woodwinds.sf2",
            instruments = "Querflöte · Saxophon · Klarinette · Oboe",
            sizeLabel = "2–35 MB",
            license = "CC / PD",
            sourceUrl = "https://www.polyphone.io/o/soundfonts/categories/woodwinds",
        ),

        // Synth & Retro
        Sf2CatalogItem(
            id = "polyphone-synths",
            category = Sf2Category.SYNTH,
            name = "Polyphone Synthesizer & Pads",
            fileName = "Polyphone_Synths.sf2",
            instruments = "Analog-Synth · Ambient-Pads · 80er-Leads",
            sizeLabel = "1–30 MB",
            license = "CC / PD",
            sourceUrl = "https://www.polyphone.io/o/soundfonts/categories/synthesizers",
        ),
        Sf2CatalogItem(
            id = "ma-synth",
            category = Sf2Category.SYNTH,
            name = "Musical Artifacts – Retro & Chiptune",
            fileName = "RetroSynth.sf2",
            instruments = "8-Bit · Chiptune · Hardware-Synths",
            sizeLabel = "0,5–25 MB",
            license = "Offen",
            sourceUrl = "https://musical-artifacts.com/artifacts?formats=sf2&tags=synth",
        ),

        // Komplett-Bänke (GM/GS)
        Sf2CatalogItem(
            id = "timgm6mb",
            category = Sf2Category.GM,
            name = "TimGM6mb.sf2 (128 GM-Instrumente)",
            fileName = "TimGM6mb.sf2",
            instruments = "Alle 128 GM-Instrumente · Ultrakompakt",
            sizeLabel = "6 MB",
            license = "GPL",
            sourceUrl = "https://musical-artifacts.com/artifacts/1230",
            directSf2Url = "https://raw.githubusercontent.com/craffel/pretty-midi/main/TimGM6mb.sf2",
        ),
        Sf2CatalogItem(
            id = "generaluser-gs",
            category = Sf2Category.GM,
            name = "GeneralUser GS SoftSynth v1.44",
            fileName = "GeneralUser_GS_SoftSynth_v1.44.sf2",
            instruments = "261 Presets · Flügel, Orgel, Streicher, Synth",
            sizeLabel = "31 MB",
            license = "GeneralUser v2.0",
            sourceUrl = "https://schristiancollins.com/generaluser.php",
            directSf2Url = "https://raw.githubusercontent.com/ibireme/SF2Piano/master/TestSF2/GeneralUser_GS_SoftSynth_v1.44.sf2",
        ),
        Sf2CatalogItem(
            id = "fluidr3-gm",
            category = Sf2Category.GM,
            name = "FluidR3_GM.sf2",
            fileName = "FluidR3_GM.sf2",
            instruments = "Komplette Studio-GM-Bank (128 Instrumente)",
            sizeLabel = "142 MB",
            license = "MIT",
            sourceUrl = "https://github.com/pianobooster/fluid-soundfont",
        ),
        Sf2CatalogItem(
            id = "musescore-general",
            category = Sf2Category.GM,
            name = "MuseScore_General.sf2",
            fileName = "MuseScore_General.sf2",
            instruments = "Hochwertige Orchester- & Piano-GM-Bank",
            sizeLabel = "206 MB",
            license = "MIT",
            sourceUrl = "https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/",
            directSf2Url = "https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf2",
        ),
    )
}
