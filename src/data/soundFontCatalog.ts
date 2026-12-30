export type Sf2CategoryId =
  | 'piano'
  | 'epiano'
  | 'organ'
  | 'strings'
  | 'guitar'
  | 'brass'
  | 'synth'
  | 'gm';

export interface Sf2CategoryMeta {
  id: Sf2CategoryId;
  label: string;
  shortLabel: string;
}

export const SF2_CATEGORIES: readonly Sf2CategoryMeta[] = [
  { id: 'piano', label: 'Klavier & Flügel', shortLabel: 'Klavier' },
  { id: 'epiano', label: 'E-Piano & Keys', shortLabel: 'E-Piano' },
  { id: 'organ', label: 'Orgel & Cembalo', shortLabel: 'Orgel' },
  { id: 'strings', label: 'Streicher & Orchester', shortLabel: 'Streicher' },
  { id: 'guitar', label: 'Gitarre & Harfe', shortLabel: 'Gitarre' },
  { id: 'brass', label: 'Bläser & Holzbläser', shortLabel: 'Bläser' },
  { id: 'synth', label: 'Synth & Retro', shortLabel: 'Synth' },
  { id: 'gm', label: 'Komplett-Bänke (GM/GS)', shortLabel: 'GM-Bänke' },
];

export interface CuratedSoundFont {
  id: string;
  category: Sf2CategoryId;
  instrumentTags: readonly string[];
  name: string;
  fileName: string;
  description: string;
  sizeLabel: string;
  license: string;
  recommendation: string;
  mobileReady: 'apk-default' | 'recommended' | 'large' | 'too-large';
  /** Direct raw .sf2 URL for 1-click in-app download (Android + CORS-friendly Web) */
  directSf2Url?: string;
  /** Official download / portal link */
  sourceUrl: string;
  sourceLabel: string;
}

export const CURATED_SOUNDFONTS: readonly CuratedSoundFont[] = [
  // ── KLAVIER & FLÜGEL ──
  {
    id: 'freepats-ydp-grand',
    category: 'piano',
    instrumentTags: ['Konzertflügel', 'Yamaha Disklavier'],
    name: 'YDP Grand Piano (FreePats)',
    fileName: 'YDP-GrandPiano.sf2',
    description: 'Warmer, natürlich gesampelter Yamaha-Flügel aus dem offenen FreePats-Projekt.',
    sizeLabel: '~46 MB',
    license: 'CC0 1.0 (Public Domain)',
    recommendation: 'Sehr gutes Solo-Klavier für Smartphones & Desktop',
    mobileReady: 'recommended',
    sourceUrl: 'https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html',
    sourceLabel: 'freepats.zenvoid.org (Piano)',
  },
  {
    id: 'freepats-upright-kw',
    category: 'piano',
    instrumentTags: ['Klavier', 'Kawai Upright'],
    name: 'Upright Piano KW (Kawai)',
    fileName: 'UprightPianoKW.sf2',
    description: 'Authentisches akustisches Kawai-Klavier mit warmem Zimmerklang für Pop, Jazz & Klassik.',
    sizeLabel: '~31 MB',
    license: 'CC0 1.0 (Public Domain)',
    recommendation: 'Kompakt & sehr direkt spielbar auf Android',
    mobileReady: 'recommended',
    sourceUrl: 'https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html',
    sourceLabel: 'freepats.zenvoid.org (Upright)',
  },
  {
    id: 'polyphone-pianos',
    category: 'piano',
    instrumentTags: ['Steinway', 'Yamaha', 'Bösendorfer', 'Honky-Tonk'],
    name: 'Polyphone Klavier- & Flügel-Sammlung',
    fileName: 'Polyphone_Pianos.sf2',
    description: 'Kuratierte Kategorie mit dutzenden kostenlosen Konzertflügel-, Upright- und Honky-Tonk-.sf2-Dateien.',
    sizeLabel: '2–120 MB',
    license: 'CC / Public Domain',
    recommendation: 'Große Auswahl an Solo-Klavieren zum Einzeldownload',
    mobileReady: 'recommended',
    sourceUrl: 'https://www.polyphone.io/o/soundfonts/categories/pianos',
    sourceLabel: 'polyphone.io/categories/pianos',
  },
  {
    id: 'salamander-grand',
    category: 'piano',
    instrumentTags: ['Yamaha C5', '16 Velocity-Layer'],
    name: 'Salamander Grand Piano',
    fileName: 'SalamanderGrandPiano.sf2',
    description: 'Sehr detailreicher Yamaha-C5-Konzertflügel mit 16 Anschlagstufen (als SFZ & kompakte SF2-Varianten).',
    sizeLabel: '1,27 GB (Voll)',
    license: 'CC BY 3.0',
    recommendation: 'Vollversion für Desktop; abgespeckte SF2-Variante für Smartphone',
    mobileReady: 'too-large',
    sourceUrl: 'https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html',
    sourceLabel: 'FreePats / Salamander',
  },

  // ── E-PIANO & KEYS ──
  {
    id: 'freepats-electric-piano',
    category: 'epiano',
    instrumentTags: ['Rhodes', 'DX7 FM', 'E-Piano'],
    name: 'FreePats Electric Piano & DX7 Keys',
    fileName: 'FreePats_ElectricPiano.sf2',
    description: 'Klassische E-Piano- und Yamaha-DX7-FM-Sounds (Hexter) für Neo-Soul, Pop & Funk.',
    sizeLabel: '~12 MB',
    license: 'CC0 1.0 (Public Domain)',
    recommendation: 'Ideal für E-Piano-Spiel auf dem Handy',
    mobileReady: 'recommended',
    sourceUrl: 'https://freepats.zenvoid.org/Piano/electric-piano.html',
    sourceLabel: 'freepats.zenvoid.org (E-Piano)',
  },
  {
    id: 'polyphone-epianos',
    category: 'epiano',
    instrumentTags: ['Fender Rhodes', 'Wurlitzer', 'Clavinet'],
    name: 'Polyphone E-Piano-Katalog (Rhodes & Wurlitzer)',
    fileName: 'Polyphone_EPianos.sf2',
    description: 'Spezialisierte SF2-Bänke für Rhodes MkI/MkII, Wurlitzer 200A und Funk-Clavinet.',
    sizeLabel: '3–45 MB',
    license: 'CC / Public Domain',
    recommendation: 'Empfohlen für Vintage-Keys',
    mobileReady: 'recommended',
    sourceUrl: 'https://www.polyphone.io/o/soundfonts/categories/electric-pianos',
    sourceLabel: 'polyphone.io/categories/electric-pianos',
  },
  {
    id: 'musical-artifacts-epiano',
    category: 'epiano',
    instrumentTags: ['FM Piano', 'Vintage Keys', 'Lo-Fi'],
    name: 'Musical Artifacts – Electric Piano SF2',
    fileName: 'MusicalArtifacts_EPiano.sf2',
    description: 'Direkt gefilterte Community-Liste kostenloser E-Piano-SoundFonts (.sf2).',
    sizeLabel: '1–50 MB',
    license: 'Diverse offene Lizenzen',
    recommendation: 'Direkte SF2-Suche für E-Pianos',
    mobileReady: 'recommended',
    sourceUrl: 'https://musical-artifacts.com/artifacts?formats=sf2&tags=electric+piano',
    sourceLabel: 'musical-artifacts.com (E-Piano)',
  },

  // ── ORGEL & CEMBALO ──
  {
    id: 'freepats-pipe-organ',
    category: 'organ',
    instrumentTags: ['Kirchenorgel', 'Aeolus Pfeifenorgel'],
    name: 'FreePats Pipe Organ',
    fileName: 'FreePats_PipeOrgan.sf2',
    description: 'Authentische Kirchenorgel (aufgenommen vom Aeolus-Pfeifenorgel-Emulator).',
    sizeLabel: '13 MiB',
    license: 'CC0 1.0 (Public Domain)',
    recommendation: 'Empfohlen für Kirchenorgel-Spiel',
    mobileReady: 'recommended',
    sourceUrl: 'https://freepats.zenvoid.org/Organ/pipe-organ.html',
    sourceLabel: 'freepats.zenvoid.org (Pipe Organ)',
  },
  {
    id: 'freepats-hammond-organ',
    category: 'organ',
    instrumentTags: ['Hammond B3', 'Rock-Orgel', 'Jazz-Orgel'],
    name: 'FreePats Electric Organ (Hammond / setBfree)',
    fileName: 'FreePats_ElectricOrgan.sf2',
    description: 'Elektromechanische Tonewheel-Orgel (Hammond-Charakter) für Blues, Rock & Gospel.',
    sizeLabel: '~10 MB',
    license: 'CC0 1.0 (Public Domain)',
    recommendation: 'Sehr kompakt & ausdrucksstark',
    mobileReady: 'recommended',
    sourceUrl: 'https://freepats.zenvoid.org/Organ/electric-organ.html',
    sourceLabel: 'freepats.zenvoid.org (Hammond)',
  },
  {
    id: 'polyphone-pipe-organ',
    category: 'organ',
    instrumentTags: ['Flötenorgel', 'Sakralorgel', 'Akkordeon'],
    name: 'Polyphone Orgel-Katalog (inkl. Pipe Organ v1.1)',
    fileName: 'Pipe_Organ_Samples_v1.1.sf2',
    description: 'Kirchen-, Flöten- und Theaterorgel-Register (ab 1,29 MB extrem schnell geladen).',
    sizeLabel: '1,3–35 MB',
    license: 'Public Domain / CC',
    recommendation: 'Extrem kompakt für sofortiges Laden',
    mobileReady: 'recommended',
    sourceUrl: 'https://www.polyphone.io/o/soundfonts/categories/organs',
    sourceLabel: 'polyphone.io/categories/organs',
  },
  {
    id: 'musical-artifacts-harpsichord',
    category: 'organ',
    instrumentTags: ['Cembalo', 'Barock', 'Spinett'],
    name: 'Musical Artifacts – Cembalo & Harpsichord SF2',
    fileName: 'Harpsichord.sf2',
    description: 'Historische Cembalo- und Barock-Tasteninstrumente im .sf2-Format.',
    sizeLabel: '2–25 MB',
    license: 'CC / Public Domain',
    recommendation: 'Ideal für Bach & Barockmusik',
    mobileReady: 'recommended',
    sourceUrl: 'https://musical-artifacts.com/artifacts?formats=sf2&tags=harpsichord',
    sourceLabel: 'musical-artifacts.com (Cembalo)',
  },

  // ── STREICHER & ORCHESTER ──
  {
    id: 'freepats-strings',
    category: 'strings',
    instrumentTags: ['Violine', 'Cello', 'Streicher-Ensemble'],
    name: 'FreePats Orchestral Strings',
    fileName: 'FreePats_Strings.sf2',
    description: 'Offene Orchester-Streicher (Violine, Bratsche, Cello, Kontrabass) für Filmmusik & Klassik.',
    sizeLabel: '~25 MB',
    license: 'CC0 1.0 (Public Domain)',
    recommendation: 'Empfohlen für warme Streicherflächen',
    mobileReady: 'recommended',
    sourceUrl: 'https://freepats.zenvoid.org/Strings/strings.html',
    sourceLabel: 'freepats.zenvoid.org (Strings)',
  },
  {
    id: 'polyphone-strings',
    category: 'strings',
    instrumentTags: ['Orchester', 'Solo-Violine', 'Pizzicato'],
    name: 'Polyphone Streicher- & Orchester-Katalog',
    fileName: 'Polyphone_Strings.sf2',
    description: 'Solo-Streicher, Kammerorchester und filmische String-Ensembles im .sf2-Format.',
    sizeLabel: '4–80 MB',
    license: 'CC / Public Domain',
    recommendation: 'Vielseitige Orchester-Auswahl',
    mobileReady: 'recommended',
    sourceUrl: 'https://www.polyphone.io/o/soundfonts/categories/strings',
    sourceLabel: 'polyphone.io/categories/strings',
  },

  // ── GITARRE & HARFE ──
  {
    id: 'freepats-spanish-guitar',
    category: 'guitar',
    instrumentTags: ['Konzertgitarre', 'Nylon', 'Akustik'],
    name: 'FreePats Spanische Konzertgitarre (Nylon)',
    fileName: 'SpanishClassicalGuitar.sf2',
    description: 'Fein gesampelte klassische Nylon-Gitarre mit natürlichem Anschlag.',
    sizeLabel: '~18 MB',
    license: 'CC0 1.0 (Public Domain)',
    recommendation: 'Klingt hervorragend mit Sustain-Modus',
    mobileReady: 'recommended',
    sourceUrl: 'https://freepats.zenvoid.org/Guitar/acoustic-guitar.html',
    sourceLabel: 'freepats.zenvoid.org (Akustikgitarre)',
  },
  {
    id: 'polyphone-guitars',
    category: 'guitar',
    instrumentTags: ['Westerngitarre', 'E-Gitarre', 'Harfe', 'Bass'],
    name: 'Polyphone Gitarren- & Zupfinstrumente',
    fileName: 'Polyphone_Guitars.sf2',
    description: 'Akustik-, E-Gitarren, Bässe und Konzertharfen als kompakte .sf2-SoundFonts.',
    sizeLabel: '2–40 MB',
    license: 'CC / Public Domain',
    recommendation: 'Ideal für Begleitung & Zupfklänge',
    mobileReady: 'recommended',
    sourceUrl: 'https://www.polyphone.io/o/soundfonts/categories/guitars',
    sourceLabel: 'polyphone.io/categories/guitars',
  },

  // ── BLÄSER & HOLZBLÄSER ──
  {
    id: 'polyphone-brass',
    category: 'brass',
    instrumentTags: ['Trompete', 'Waldhorn', 'Posaune', 'Brass-Section'],
    name: 'Polyphone Blechbläser-Katalog (Brass)',
    fileName: 'Polyphone_Brass.sf2',
    description: 'Trompeten, Waldhörner, Posaunen und Big-Band-Brass-Ensembles als .sf2.',
    sizeLabel: '3–45 MB',
    license: 'CC / Public Domain',
    recommendation: 'Für Big-Band, Jazz & Orchester',
    mobileReady: 'recommended',
    sourceUrl: 'https://www.polyphone.io/o/soundfonts/categories/brass',
    sourceLabel: 'polyphone.io/categories/brass',
  },
  {
    id: 'polyphone-woodwinds',
    category: 'brass',
    instrumentTags: ['Querflöte', 'Saxophon', 'Klarinette', 'Oboe'],
    name: 'Polyphone Holzbläser & Saxophon',
    fileName: 'Polyphone_Woodwinds.sf2',
    description: 'Querflöten, Alt-/Tenorsaxophone, Klarinetten und Oboen als kompakte .sf2-Dateien.',
    sizeLabel: '2–35 MB',
    license: 'CC / Public Domain',
    recommendation: 'Sehr leichtgewichtig auf Android',
    mobileReady: 'recommended',
    sourceUrl: 'https://www.polyphone.io/o/soundfonts/categories/woodwinds',
    sourceLabel: 'polyphone.io/categories/woodwinds',
  },

  // ── SYNTH & RETRO ──
  {
    id: 'polyphone-synths',
    category: 'synth',
    instrumentTags: ['Analog-Synth', 'Pads', 'Leads', '80er'],
    name: 'Polyphone Synthesizer & Pads',
    fileName: 'Polyphone_Synths.sf2',
    description: 'Analoge Polysynths, warme Ambient-Pads, Moog-Bässe und 80er-Lead-Sounds.',
    sizeLabel: '1–30 MB',
    license: 'CC / Public Domain',
    recommendation: 'Blitzschnell im RAM & kreativ spielbar',
    mobileReady: 'recommended',
    sourceUrl: 'https://www.polyphone.io/o/soundfonts/categories/synthesizers',
    sourceLabel: 'polyphone.io/categories/synthesizers',
  },
  {
    id: 'musical-artifacts-retro-synth',
    category: 'synth',
    instrumentTags: ['Chiptune', '8-Bit', 'Gameboy', 'Retro'],
    name: 'Musical Artifacts – Retro & Chiptune Synth SF2',
    fileName: 'RetroSynth_Chiptune.sf2',
    description: '8-Bit-, 16-Bit- und klassische Hardware-Synthesizer-SoundFonts der Community.',
    sizeLabel: '0,5–25 MB',
    license: 'Diverse offene Lizenzen',
    recommendation: 'Perfekt für Chiptune & Synthwave',
    mobileReady: 'recommended',
    sourceUrl: 'https://musical-artifacts.com/artifacts?formats=sf2&tags=synth',
    sourceLabel: 'musical-artifacts.com (Synth)',
  },

  // ── KOMPLETT-BÄNKE (GM/GS – ALLE 128 INSTRUMENTE) ──
  {
    id: 'timgm6mb',
    category: 'gm',
    instrumentTags: ['128 GM-Instrumente', 'Klavier', 'Orgel', 'Streicher'],
    name: 'TimGM6mb.sf2',
    fileName: 'TimGM6mb.sf2',
    description: 'Kompakte General-MIDI-Basisbank mit allen 128 Instrumenten — blitzschnell im RAM.',
    sizeLabel: '6 MB',
    license: 'GPL',
    recommendation: 'APK-Standard-Asset · 1-Klick-Direktdownload',
    mobileReady: 'apk-default',
    directSf2Url: 'https://raw.githubusercontent.com/craffel/pretty-midi/main/TimGM6mb.sf2',
    sourceUrl: 'https://musical-artifacts.com/artifacts/1230',
    sourceLabel: 'GitHub / Musical Artifacts',
  },
  {
    id: 'generaluser-gs-144',
    category: 'gm',
    instrumentTags: ['261 Presets', 'GM/GS', 'Flügel', 'Streicher', 'Synth'],
    name: 'GeneralUser GS (SoftSynth v1.44)',
    fileName: 'GeneralUser_GS_SoftSynth_v1.44.sf2',
    description: 'Ausgewogene GM/GS-Komplettbank (Flügel, E-Piano, Orgel, Streicher, Gitarren, Bläser, Synths).',
    sizeLabel: '31 MB',
    license: 'GeneralUser GS License v2.0',
    recommendation: 'Top-Empfehlung für Android & TinySoundFont · Direktdownload',
    mobileReady: 'recommended',
    directSf2Url: 'https://raw.githubusercontent.com/ibireme/SF2Piano/master/TestSF2/GeneralUser_GS_SoftSynth_v1.44.sf2',
    sourceUrl: 'https://schristiancollins.com/generaluser.php',
    sourceLabel: 'schristiancollins.com',
  },
  {
    id: 'fluidr3-gm',
    category: 'gm',
    instrumentTags: ['128 GM-Instrumente', 'Konzertflügel', 'Orchester'],
    name: 'FluidR3_GM.sf2',
    fileName: 'FluidR3_GM.sf2',
    description: 'Vollständige GM-Studio-Bank mit warmen Klavieren, Streichern, Orgel, Bläsern und E-Piano.',
    sizeLabel: '142 MB',
    license: 'MIT-Lizenz',
    recommendation: 'Sehr guter Allrounder (über App-Speicher nachladen)',
    mobileReady: 'large',
    sourceUrl: 'https://github.com/pianobooster/fluid-soundfont',
    sourceLabel: 'GitHub (pianobooster/fluid-soundfont)',
  },
  {
    id: 'musescore-general',
    category: 'gm',
    instrumentTags: ['GM-Komplett', 'Orchester', 'Studio-Qualität'],
    name: 'MuseScore_General.sf2',
    fileName: 'MuseScore_General.sf2',
    description: 'Vollständige GM-Bank auf FluidR3-Basis (unkomprimierte .sf2-Version für TinySoundFont).',
    sizeLabel: '206 MB',
    license: 'MIT-Lizenz',
    recommendation: 'Hohe Klangqualität · Direktdownload (.sf2)',
    mobileReady: 'large',
    directSf2Url: 'https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf2',
    sourceUrl: 'https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/',
    sourceLabel: 'OSU Open Source Lab Mirror',
  },
];
