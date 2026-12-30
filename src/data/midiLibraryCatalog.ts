export type MidiPortalCategory = 'classic' | 'pop_film' | 'games_anime' | 'learning';

export interface MidiLibraryPortal {
  id: string;
  name: string;
  category: MidiPortalCategory;
  url: string;
  description: string;
  highlights: string;
}

export const MIDI_PORTAL_CATEGORIES: readonly { id: MidiPortalCategory; label: string }[] = [
  { id: 'classic', label: 'Klassik & Klavier' },
  { id: 'pop_film', label: 'Pop, Rock & Film' },
  { id: 'games_anime', label: 'Games & Anime' },
  { id: 'learning', label: 'Übungen & Gemeinfrei' },
];

export const CURATED_MIDI_PORTALS: readonly MidiLibraryPortal[] = [
  {
    id: 'piano-midi-de',
    name: 'Classical Piano MIDI Page (piano-midi.de)',
    category: 'classic',
    url: 'https://www.piano-midi.de/',
    description:
      'Hochwertige, musikalisch eingespielte Klavier-MIDIs (Chopin, Beethoven, Debussy, Mozart, Bach) mit echter Dynamik und getrennten Händen.',
    highlights: '300+ Klavierstücke · Deutsch/Englisch · Direkt-Download (.mid)',
  },
  {
    id: 'bitmidi',
    name: 'BitMidi',
    category: 'pop_film',
    url: 'https://bitmidi.com/',
    description:
      'Über 100.000 kostenlose MIDI-Dateien aus Pop, Filmmusik, Klassik und Charts mit schneller Suche und 1-Klick-.mid-Download.',
    highlights: '100.000+ Songs · Schnelle Suche · Ohne Anmeldung',
  },
  {
    id: 'mutopia',
    name: 'Mutopia Project (Gemeinfreie Klavier-MIDIs)',
    category: 'learning',
    url: 'https://www.mutopiaproject.org/cgibin/make-table.cgi?Instrument=Piano',
    description:
      'Gemeinfreie (Public Domain / CC) Klaviernoten und exakt gesetzte MIDI-Dateien für Anfänger bis Fortgeschrittene.',
    highlights: '100% legal & kostenlos · Nach Schwierigkeit sortierbar',
  },
  {
    id: 'kunstderfuge',
    name: 'Kunst der Fuge (Klassik-Archiv)',
    category: 'classic',
    url: 'https://www.kunstderfuge.com/',
    description:
      'Eines der weltweit größten Archive für klassische Klavier- und Cembalomusik (Bach, Liszt, Rachmaninow, Schubert).',
    highlights: '19.000+ klassische Werke · Ideal für Synthesia-Übungen',
  },
  {
    id: 'freemidi',
    name: 'FreeMIDI.org',
    category: 'pop_film',
    url: 'https://freemidi.org/',
    description:
      'Große Sammlung aktueller Pop-, Rock-, Jazz- und Soundtrack-Arrangements als Standard-MIDI-Dateien.',
    highlights: 'Pop, Rock, Jazz, Soundtracks · Direkt-Download',
  },
  {
    id: 'vgmusic',
    name: 'VGMusic (Videospiel-Klavier & Soundtracks)',
    category: 'games_anime',
    url: 'https://www.vgmusic.com/',
    description:
      'Riesiges Community-Archiv mit tausenden Videospiel-Melodien (Zelda, Mario, Final Fantasy, Undertale) als .mid-Dateien.',
    highlights: '30.000+ Game-MIDIs · Nach Konsole & Spiel sortiert',
  },
  {
    id: 'musescore-piano',
    name: 'MuseScore Klavier-Community',
    category: 'games_anime',
    url: 'https://musescore.com/hub/piano',
    description:
      'Riesige Auswahl an modernen Klavier-Arrangements für Anime, Filmmusik und Pop (Export als .mid verfügbar).',
    highlights: 'Moderne Arrangements · Film, Anime & Pop',
  },
];
