export interface CuratedSoundFont {
  id: string;
  name: string;
  fileName: string;
  description: string;
  sizeLabel: string;
  license: string;
  recommendation: string;
  mobileReady: 'apk-default' | 'recommended' | 'large' | 'too-large';
  /** Direct raw .sf2 URL for 1-click in-app download (Android + CORS-friendly Web) */
  directSf2Url?: string;
  /** Official source / mirror page */
  sourceUrl: string;
  sourceLabel: string;
}

export const CURATED_SOUNDFONTS: readonly CuratedSoundFont[] = [
  {
    id: 'timgm6mb',
    name: 'TimGM6mb.sf2',
    fileName: 'TimGM6mb.sf2',
    description: 'Minimale GM-Basisbank (ehem. MuseScore 1.0) — kompakt und blitzschnell im RAM.',
    sizeLabel: '6 MB',
    license: 'GPL',
    recommendation: 'APK-Standard-Asset (wird per GitHub Actions direkt eingebettet)',
    mobileReady: 'apk-default',
    directSf2Url: 'https://raw.githubusercontent.com/craffel/pretty-midi/main/TimGM6mb.sf2',
    sourceUrl: 'https://musical-artifacts.com/artifacts/1230',
    sourceLabel: 'GitHub / Musical Artifacts',
  },
  {
    id: 'generaluser-gs-144',
    name: 'GeneralUser GS (SoftSynth v1.44)',
    fileName: 'GeneralUser_GS_SoftSynth_v1.44.sf2',
    description: 'Kompakte GM/GS-Bank (261 Presets + 13 Drum-Kits in v2.0.3; v1.44 SoftSynth optimal für TinySoundFont).',
    sizeLabel: '31 MB',
    license: 'GeneralUser GS License v2.0',
    recommendation: 'Empfohlen für Smartphones & TinySoundFont',
    mobileReady: 'recommended',
    directSf2Url: 'https://raw.githubusercontent.com/ibireme/SF2Piano/master/TestSF2/GeneralUser_GS_SoftSynth_v1.44.sf2',
    sourceUrl: 'https://schristiancollins.com/generaluser.php',
    sourceLabel: 'schristiancollins.com',
  },
  {
    id: 'freepats-pipe-organ',
    name: 'FreePats Pipe Organ',
    fileName: 'FreePats_PipeOrgan.sf2',
    description: 'Authentische Kirchenorgel (aufgenommen vom Aeolus-Pfeifenorgel-Emulator).',
    sizeLabel: '13 MiB',
    license: 'CC0 1.0 (Public Domain)',
    recommendation: 'Empfohlen für Kirchenorgel-Spiel',
    mobileReady: 'recommended',
    sourceUrl: 'https://freepats.zenvoid.org/Organ/pipe-organ.html',
    sourceLabel: 'freepats.zenvoid.org',
  },
  {
    id: 'polyphone-pipe-organ',
    name: 'Pipe Organ Samples (v1.1)',
    fileName: 'Pipe_Organ_Samples_v1.1.sf2',
    description: 'Synthetisierte Kirchen- und Flötenorgel-Register — extrem kompakt.',
    sizeLabel: '1,29 MB',
    license: 'Public Domain',
    recommendation: 'Extrem kompakt für sofortiges Laden',
    mobileReady: 'recommended',
    sourceUrl: 'https://www.polyphone.io/o/soundfonts/categories/organs',
    sourceLabel: 'polyphone.io',
  },
  {
    id: 'fluidr3-gm',
    name: 'FluidR3_GM.sf2',
    fileName: 'FluidR3_GM.sf2',
    description: 'Vollständige GM-Bank mit warmen Klavieren, Streichern, Orgel und E-Piano.',
    sizeLabel: '142 MB',
    license: 'MIT-Lizenz',
    recommendation: 'Sehr guter Allrounder (über App-Speicher nachladen, nicht ins Git)',
    mobileReady: 'large',
    sourceUrl: 'https://github.com/pianobooster/fluid-soundfont',
    sourceLabel: 'GitHub (pianobooster/fluid-soundfont)',
  },
  {
    id: 'musescore-general',
    name: 'MuseScore_General.sf2',
    fileName: 'MuseScore_General.sf2',
    description: 'Vollständige GM-Bank auf FluidR3-Basis. Wichtig: Unbedingt .sf2 laden, nicht die komprimierte .sf3 (38 MB).',
    sizeLabel: '206 MB',
    license: 'MIT-Lizenz',
    recommendation: 'Hohe Klangqualität (nur .sf2 kompatibel mit TinySoundFont)',
    mobileReady: 'large',
    directSf2Url: 'https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf2',
    sourceUrl: 'https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/',
    sourceLabel: 'OSU Open Source Lab Mirror',
  },
  {
    id: 'salamander-grand',
    name: 'Salamander Grand Piano',
    fileName: 'SalamanderGrandPiano.sf2',
    description: 'Sehr detailreicher Yamaha-C5-Konzertflügel mit 16 Velocity-Layern.',
    sizeLabel: '1,27 GB',
    license: 'CC BY 3.0',
    recommendation: 'Als Gesamtpaket zu groß für Smartphone-RAM (nur Desktop oder abgespeckte SF2-Variante)',
    mobileReady: 'too-large',
    sourceUrl: 'https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html',
    sourceLabel: 'FreePats / Salamander',
  },
];
