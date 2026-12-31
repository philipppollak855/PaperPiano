import type { ScheduledNoteEvent } from './partnerVisualizer';
import { buildConcertDemoScore } from './partnerVisualizer';
import { getKeyboardSpec, type KeyboardSize } from './keyboardGeometry';

export interface ParsedMidiSong {
  title: string;
  notes: ScheduledNoteEvent[];
  durationMs: number;
  bpm: number;
  trackCount: number;
}

export interface BuiltinSongSpec {
  id: string;
  title: string;
  composer: string;
  difficulty: 'Anfänger' | 'Leicht' | 'Mittel' | 'Konzert';
  bpm: number;
  description: string;
  build: () => ParsedMidiSong;
}

export type PracticeHandFilter = 'both' | 'right' | 'left';

export interface GuideTargetState {
  /** Notes currently awaiting user press right at the playhead */
  waitingNotes: ScheduledNoteEvent[];
  /** Upcoming lookahead notes (within next ~900ms) for soft key illumination */
  upcomingNotes: ScheduledNoteEvent[];
  /** Notes from the non-practiced hand that should auto-play */
  autoPlayNotes: ScheduledNoteEvent[];
}

// ============================================================================
// Standard MIDI File (SMF Format 0 & 1) Binary Parser — Zero Dependencies
// ============================================================================

function readUint16BE(data: Uint8Array, offset: number): number {
  return (data[offset] << 8) | data[offset + 1];
}

function readUint32BE(data: Uint8Array, offset: number): number {
  return (
    ((data[offset] << 24) >>> 0) |
    (data[offset + 1] << 16) |
    (data[offset + 2] << 8) |
    data[offset + 3]
  );
}

function readAscii(data: Uint8Array, offset: number, length: number): string {
  let out = '';
  const end = Math.min(data.length, offset + length);
  for (let i = offset; i < end; i++) {
    out += String.fromCharCode(data[i]);
  }
  return out;
}

function readVarLen(data: Uint8Array, offset: number): { value: number; nextOffset: number } {
  let value = 0;
  let pos = offset;
  let guard = 0;
  while (pos < data.length && guard < 4) {
    const b = data[pos++];
    value = (value << 7) | (b & 0x7f);
    guard++;
    if ((b & 0x80) === 0) break;
  }
  return { value, nextOffset: pos };
}

interface RawTickNote {
  midi: number;
  startTick: number;
  endTick: number;
  velocity: number;
  trackIndex: number;
  channel: number;
}

interface TempoChange {
  tick: number;
  usPerQuarter: number;
}

/**
 * Converts a Standard MIDI File (.mid / .midi) ArrayBuffer into a timed song
 * with accurate tempo-map conversion and automatic left/right hand assignment.
 */
export function parseMidiFile(buffer: ArrayBuffer, fallbackTitle = 'Unbenanntes MIDI'): ParsedMidiSong {
  const data = new Uint8Array(buffer);
  if (data.length < 14 || readAscii(data, 0, 4) !== 'MThd') {
    throw new Error('Ungültige MIDI-Datei (MThd-Header fehlt).');
  }

  const headerLen = readUint32BE(data, 4);
  const trackCount = readUint16BE(data, 10);
  const division = readUint16BE(data, 12);
  if ((division & 0x8000) !== 0) {
    throw new Error('SMPTE-Zeitcode MIDI-Dateien werden derzeit nicht unterstützt.');
  }
  const ticksPerQuarter = Math.max(1, division);

  const tempoChanges: TempoChange[] = [{ tick: 0, usPerQuarter: 500000 }]; // Default 120 BPM
  const rawNotes: RawTickNote[] = [];
  let detectedTitle = '';

  let pos = 8 + headerLen;
  let parsedTracks = 0;

  while (pos + 8 <= data.length && parsedTracks < Math.max(1, trackCount)) {
    const chunkId = readAscii(data, pos, 4);
    const chunkLen = readUint32BE(data, pos + 4);
    const chunkStart = pos + 8;
    const chunkEnd = Math.min(data.length, chunkStart + chunkLen);
    pos = chunkEnd;

    if (chunkId !== 'MTrk') continue;
    const trackIdx = parsedTracks++;

    let cursor = chunkStart;
    let absTick = 0;
    let runningStatus = 0;
    // Key: (channel << 8) | midi -> stack of active notes
    const activeStarts = new Map<number, { startTick: number; velocity: number }[]>();

    while (cursor < chunkEnd) {
      const vlq = readVarLen(data, cursor);
      absTick += vlq.value;
      cursor = vlq.nextOffset;
      if (cursor >= chunkEnd) break;

      let status = data[cursor];
      if (status < 0x80) {
        if (runningStatus === 0) break;
        status = runningStatus;
      } else {
        cursor++;
        if (status < 0xf0) {
          runningStatus = status;
        }
      }

      if (status === 0xff) {
        // Meta event
        if (cursor >= chunkEnd) break;
        const metaType = data[cursor++];
        const lenInfo = readVarLen(data, cursor);
        cursor = lenInfo.nextOffset;
        const metaEnd = Math.min(chunkEnd, cursor + lenInfo.value);

        if (metaType === 0x51 && lenInfo.value === 3 && cursor + 3 <= chunkEnd) {
          const us = (data[cursor] << 16) | (data[cursor + 1] << 8) | data[cursor + 2];
          if (us > 0) tempoChanges.push({ tick: absTick, usPerQuarter: us });
        } else if (metaType === 0x03 && !detectedTitle && lenInfo.value > 0) {
          const candidate = readAscii(data, cursor, lenInfo.value).trim();
          if (candidate.length >= 2) detectedTitle = candidate;
        } else if (metaType === 0x2f) {
          cursor = metaEnd;
          break;
        }
        cursor = metaEnd;
        continue;
      }

      if (status === 0xf0 || status === 0xf7) {
        // SysEx event
        const lenInfo = readVarLen(data, cursor);
        cursor = Math.min(chunkEnd, lenInfo.nextOffset + lenInfo.value);
        continue;
      }

      const eventType = status & 0xf0;
      const channel = status & 0x0f;

      if (eventType === 0xc0 || eventType === 0xd0) {
        cursor += 1;
        continue;
      }

      if (cursor + 2 > chunkEnd) break;
      const d1 = data[cursor++];
      const d2 = data[cursor++];

      // Skip percussion channel 10 (index 9) for piano keyboard visualization
      if (channel === 9) continue;

      if (eventType === 0x90 && d2 > 0) {
        const key = (channel << 8) | d1;
        const stack = activeStarts.get(key) ?? [];
        stack.push({ startTick: absTick, velocity: d2 / 127 });
        activeStarts.set(key, stack);
      } else if (eventType === 0x80 || (eventType === 0x90 && d2 === 0)) {
        const key = (channel << 8) | d1;
        const stack = activeStarts.get(key);
        const started = stack?.shift();
        if (started) {
          rawNotes.push({
            midi: d1,
            startTick: started.startTick,
            endTick: Math.max(started.startTick + Math.round(ticksPerQuarter * 0.12), absTick),
            velocity: started.velocity,
            trackIndex: trackIdx,
            channel,
          });
        }
      }
    }

    // Close any unclosed notes at end of track
    for (const [key, stack] of activeStarts.entries()) {
      const midi = key & 0xff;
      const channel = (key >> 8) & 0x0f;
      for (const started of stack) {
        rawNotes.push({
          midi,
          startTick: started.startTick,
          endTick: Math.max(started.startTick + ticksPerQuarter, absTick),
          velocity: started.velocity,
          trackIndex: trackIdx,
          channel,
        });
      }
    }
  }

  if (rawNotes.length === 0) {
    throw new Error('Diese MIDI-Datei enthält keine spielbaren Klaviernoten.');
  }

  // Sort tempo map and build tick -> ms converter
  tempoChanges.sort((a, b) => a.tick - b.tick);
  const compactTempo: TempoChange[] = [];
  for (const tc of tempoChanges) {
    const prev = compactTempo[compactTempo.length - 1];
    if (prev && prev.tick === tc.tick) {
      prev.usPerQuarter = tc.usPerQuarter;
    } else {
      compactTempo.push({ ...tc });
    }
  }

  const tickToMs = (targetTick: number): number => {
    let ms = 0;
    let prevTick = 0;
    let usPerQ = compactTempo[0]?.usPerQuarter ?? 500000;
    for (let i = 1; i < compactTempo.length; i++) {
      const next = compactTempo[i];
      if (targetTick <= next.tick) break;
      ms += ((next.tick - prevTick) * usPerQ) / (ticksPerQuarter * 1000);
      prevTick = next.tick;
      usPerQ = next.usPerQuarter;
    }
    ms += ((targetTick - prevTick) * usPerQ) / (ticksPerQuarter * 1000);
    return ms;
  };

  // Determine hand split: if multiple note-bearing tracks exist, assign lower-pitch tracks to left hand
  const trackPitchStats = new Map<number, { sum: number; count: number }>();
  for (const n of rawNotes) {
    const stat = trackPitchStats.get(n.trackIndex) ?? { sum: 0, count: 0 };
    stat.sum += n.midi;
    stat.count += 1;
    trackPitchStats.set(n.trackIndex, stat);
  }

  const multiTrackHandMap = new Map<number, 'left' | 'right'>();
  if (trackPitchStats.size >= 2) {
    const sortedTracks = Array.from(trackPitchStats.entries()).sort(
      (a, b) => a[1].sum / a[1].count - b[1].sum / b[1].count
    );
    const splitIdx = Math.floor(sortedTracks.length / 2);
    sortedTracks.forEach(([tIdx, stat], rank) => {
      const avg = stat.sum / stat.count;
      multiTrackHandMap.set(tIdx, rank < splitIdx && avg < 64 ? 'left' : 'right');
    });
  }

  // Normalize start offset so song starts cleanly after a small 450ms lead-in
  rawNotes.sort((a, b) => a.startTick - b.startTick || a.midi - b.midi);
  const firstStartMs = tickToMs(rawNotes[0].startTick);
  const leadInMs = 450;

  let maxEndMs = 0;
  const notes: ScheduledNoteEvent[] = rawNotes.map((n, idx) => {
    const startMs = Math.max(0, Math.round(tickToMs(n.startTick) - firstStartMs + leadInMs));
    const endMs = Math.max(startMs + 60, Math.round(tickToMs(n.endTick) - firstStartMs + leadInMs));
    if (endMs > maxEndMs) maxEndMs = endMs;

    const midi = n.midi;

    const hand: 'left' | 'right' =
      multiTrackHandMap.size >= 2
        ? multiTrackHandMap.get(n.trackIndex) ?? (midi < 60 ? 'left' : 'right')
        : midi < 60
        ? 'left'
        : 'right';

    return {
      id: idx + 1,
      midi,
      startMs,
      durationMs: Math.max(60, endMs - startMs),
      velocity: n.velocity,
      hand,
    };
  });

  const primaryUs = compactTempo[0]?.usPerQuarter ?? 500000;
  const bpm = Math.max(40, Math.min(240, Math.round(60_000_000 / primaryUs)));
  const cleanFallback = fallbackTitle.replace(/\.(mid|midi)$/i, '').trim() || 'MIDI-Stück';

  return {
    title: detectedTitle || cleanFallback,
    notes,
    durationMs: Math.max(2000, maxEndMs + 900),
    bpm,
    trackCount: parsedTracks,
  };
}

export function finalizeRecordedNotes(
  notes: ScheduledNoteEvent[],
  held: Map<number, { startMs: number; velocity: number }>,
  endMs: number,
  pitches: Iterable<number> = held.keys(),
  minDurationMs = 60,
): boolean {
  const previousCount = notes.length;
  for (const midi of pitches) {
    const started = held.get(midi);
    if (!started) continue;
    held.delete(midi);
    notes.push({
      id: notes.length + 1,
      midi,
      startMs: started.startMs,
      durationMs: Math.max(minDurationMs, endMs - started.startMs),
      velocity: started.velocity,
      hand: midi < 60 ? 'left' : 'right',
    });
  }
  return notes.length !== previousCount;
}

export function enhanceMidiDynamics(notes: ScheduledNoteEvent[], bpm = 120): ScheduledNoteEvent[] {
  if (notes.length < 4) return notes;
  let low = 1;
  let high = 0;
  let start = Infinity;
  for (const note of notes) {
    if (!Number.isFinite(note.velocity) || note.velocity <= 0 || note.velocity > 1) return notes;
    low = Math.min(low, note.velocity);
    high = Math.max(high, note.velocity);
    start = Math.min(start, note.startMs);
  }
  if (high - low > 6 / 127) return notes;

  const beatMs = 60000 / (Number.isFinite(bpm) && bpm > 0 ? bpm : 120);
  return notes.map((note) => {
    const beat = (note.startMs - start) / beatMs;
    const beatIndex = Math.round(beat);
    const pulse = Math.abs(beat - beatIndex) < 0.09 ? (beatIndex % 4 === 0 ? 3 : 0.8) : -1.4;
    const phrase = 2.4 * Math.sin((beat / 8) * Math.PI * 2 - Math.PI / 5);
    const voicing = note.hand === 'right' ? 3 : -3;
    const nuance = 1.2 * Math.sin(note.id * 2.39996 + note.midi * 0.17);
    const room = Math.min(1, 0.25 + note.velocity * 4, 0.25 + (1 - note.velocity) * 4);
    const velocity = Math.max(1 / 127, Math.min(1, note.velocity + (pulse + phrase + voicing + nuance) * room / 127));
    return { ...note, velocity };
  });
}

export function prepareMidiPlayback(song: ParsedMidiSong, size: KeyboardSize, expressive: boolean): ParsedMidiSong {
  const { midiMin, midiMax } = getKeyboardSpec(size);
  const voiced = expressive ? enhanceMidiDynamics(song.notes, song.bpm) : song.notes;
  const notes = voiced.some(({ midi }) => midi < midiMin || midi > midiMax) ? voiced.map((note) => {
    let midi = note.midi;
    while (midi < midiMin) midi += 12;
    while (midi > midiMax) midi -= 12;
    return midi === note.midi ? note : { ...note, midi };
  }) : voiced;
  return notes === song.notes ? song : { ...song, notes };
}

// ============================================================================
// Standard MIDI File (SMF Format 0) Binary Encoder — For Recordings & Export
// ============================================================================

function encodeVarLen(value: number): number[] {
  let v = Math.max(0, Math.round(value));
  const bytes: number[] = [v & 0x7f];
  v >>= 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return bytes;
}

/**
 * Encodes scheduled piano notes into a valid downloadable Standard MIDI File (.mid).
 */
export function encodeMidiFile(
  notes: readonly ScheduledNoteEvent[],
  title = 'PaperPiano Aufnahme',
  bpm = 120
): Uint8Array<ArrayBuffer> {
  const ticksPerQuarter = 480;
  const safeBpm = Math.max(40, Math.min(240, Math.round(bpm)));
  const usPerQuarter = Math.round(60_000_000 / safeBpm);
  const msToTick = (ms: number) => Math.max(0, Math.round((ms * ticksPerQuarter * 1000) / usPerQuarter));

  interface MidiTrackMsg {
    tick: number;
    order: number;
    bytes: number[];
  }

  const msgs: MidiTrackMsg[] = [];
  // Track name meta event
  const titleBytes = Array.from(new TextEncoder().encode(title.slice(0, 80)));
  msgs.push({ tick: 0, order: 0, bytes: [0xff, 0x03, ...encodeVarLen(titleBytes.length), ...titleBytes] });
  // Tempo meta event
  msgs.push({
    tick: 0,
    order: 1,
    bytes: [0xff, 0x51, 0x03, (usPerQuarter >> 16) & 0xff, (usPerQuarter >> 8) & 0xff, usPerQuarter & 0xff],
  });
  // Acoustic Grand Piano program change (ch 0)
  msgs.push({ tick: 0, order: 2, bytes: [0xc0, 0x00] });

  for (const n of notes) {
    const startTick = msToTick(n.startMs);
    const endTick = Math.max(startTick + 16, msToTick(n.startMs + n.durationMs));
    const midi = Math.max(0, Math.min(127, Math.round(n.midi)));
    const vel = Math.max(1, Math.min(127, Math.round(n.velocity * 127)));
    msgs.push({ tick: startTick, order: 10, bytes: [0x90, midi, vel] });
    msgs.push({ tick: endTick, order: 5, bytes: [0x80, midi, 0x00] });
  }

  msgs.sort((a, b) => a.tick - b.tick || a.order - b.order);

  const trackData: number[] = [];
  let prevTick = 0;
  for (const m of msgs) {
    const delta = Math.max(0, m.tick - prevTick);
    prevTick = m.tick;
    trackData.push(...encodeVarLen(delta), ...m.bytes);
  }
  // End of Track meta event
  trackData.push(0x00, 0xff, 0x2f, 0x00);

  const totalLen = 14 + 8 + trackData.length;
  const out = new Uint8Array(new ArrayBuffer(totalLen));
  const view = new DataView(out.buffer);

  // MThd header (Format 0, 1 track, 480 TPQ)
  out.set([0x4d, 0x54, 0x68, 0x64], 0); // "MThd"
  view.setUint32(4, 6, false);
  view.setUint16(8, 0, false);
  view.setUint16(10, 1, false);
  view.setUint16(12, ticksPerQuarter, false);

  // MTrk header
  out.set([0x4d, 0x54, 0x72, 0x6b], 14); // "MTrk"
  view.setUint32(18, trackData.length, false);
  out.set(trackData, 22);

  return out;
}

// ============================================================================
// Learning Mode (Lernhilfe / Wait-for-Note) Pure Target Evaluation
// ============================================================================

/**
 * Evaluates which notes are awaiting user input right at the playhead,
 * which upcoming keys should softly glow (Leuchttasten), and which notes
 * belong to the non-practiced accompaniment hand.
 */
export function evaluateLearningStep(
  notes: readonly ScheduledNoteEvent[],
  playheadMs: number,
  handFilter: PracticeHandFilter,
  completedNoteIds: ReadonlySet<number>,
  waitWindowMs = 65,
  lookaheadGlowMs = 850
): GuideTargetState {
  const waitingNotes: ScheduledNoteEvent[] = [];
  const upcomingNotes: ScheduledNoteEvent[] = [];
  const autoPlayNotes: ScheduledNoteEvent[] = [];

  for (const n of notes) {
    const isPracticedHand = handFilter === 'both' || n.hand === handFilter;

    if (isPracticedHand) {
      if (!completedNoteIds.has(n.id)) {
        // Due at or just passed the strike line
        if (n.startMs <= playheadMs + waitWindowMs && n.startMs >= playheadMs - 180) {
          waitingNotes.push(n);
        } else if (n.startMs > playheadMs + waitWindowMs && n.startMs <= playheadMs + lookaheadGlowMs) {
          upcomingNotes.push(n);
        }
      }
    } else {
      // Accompaniment hand plays automatically
      if (playheadMs >= n.startMs && playheadMs <= n.startMs + n.durationMs) {
        autoPlayNotes.push(n);
      }
    }
  }

  return { waitingNotes, upcomingNotes, autoPlayNotes };
}

// ============================================================================
// 5 Built-in Offline Learning & Concert Songs (Zero Network Required)
// ============================================================================

function makeStepScore(
  title: string,
  bpm: number,
  stepBeats: number,
  entries: readonly (readonly [number, number, number, 'left' | 'right', number?])[]
): ParsedMidiSong {
  const beatMs = 60000 / bpm;
  const stepMs = beatMs * stepBeats;
  const leadIn = 600;
  let maxEnd = 0;
  const notes: ScheduledNoteEvent[] = entries.map(([step, rawMidi, durSteps, hand, vel], i) => {
    let midi = rawMidi;
    while (midi < 36) midi += 12;
    while (midi > 96) midi -= 12;
    const startMs = Math.round(leadIn + step * stepMs);
    const durationMs = Math.max(120, Math.round(durSteps * stepMs * 0.92));
    if (startMs + durationMs > maxEnd) maxEnd = startMs + durationMs;
    return {
      id: i + 1,
      midi,
      startMs,
      durationMs,
      velocity: vel ?? (hand === 'right' ? 0.85 : 0.68),
      hand,
    };
  });
  notes.sort((a, b) => a.startMs - b.startMs || a.midi - b.midi);
  return {
    title,
    notes,
    durationMs: maxEnd + 1100,
    bpm,
    trackCount: 2,
  };
}

export const BUILTIN_MIDI_SONGS: readonly BuiltinSongSpec[] = [
  {
    id: 'builtin-nocturne',
    title: 'Konzert-Nocturne (Demo)',
    composer: 'PaperPiano Studio',
    difficulty: 'Konzert',
    bpm: 108,
    description: 'Fließende Arpeggien und hohe Singmelodie — ideal für Konzert-Visualisierung.',
    build: () => {
      const demo = buildConcertDemoScore();
      return {
        title: 'Konzert-Nocturne (Demo)',
        notes: demo.notes,
        durationMs: demo.loopDurationMs,
        bpm: 108,
        trackCount: 2,
      };
    },
  },
  {
    id: 'builtin-ode',
    title: 'Ode an die Freude',
    composer: 'L. van Beethoven',
    difficulty: 'Anfänger',
    bpm: 104,
    description: 'Der perfekte Einstieg mit 5 Tönen in der rechten Hand und ruhigen Basstönen links.',
    build: () =>
      makeStepScore('Ode an die Freude', 104, 1, [
        // Phrase 1
        [0, 64, 1, 'right'], [0, 48, 4, 'left'],
        [1, 64, 1, 'right'],
        [2, 65, 1, 'right'],
        [3, 67, 1, 'right'],
        [4, 67, 1, 'right'], [4, 43, 4, 'left'],
        [5, 65, 1, 'right'],
        [6, 64, 1, 'right'],
        [7, 62, 1, 'right'],
        [8, 60, 1, 'right'], [8, 48, 4, 'left'],
        [9, 60, 1, 'right'],
        [10, 62, 1, 'right'],
        [11, 64, 1, 'right'],
        [12, 64, 1.5, 'right'], [12, 43, 4, 'left'],
        [13.5, 62, 0.5, 'right'],
        [14, 62, 2, 'right'],
        // Phrase 2
        [16, 64, 1, 'right'], [16, 48, 4, 'left'],
        [17, 64, 1, 'right'],
        [18, 65, 1, 'right'],
        [19, 67, 1, 'right'],
        [20, 67, 1, 'right'], [20, 43, 4, 'left'],
        [21, 65, 1, 'right'],
        [22, 64, 1, 'right'],
        [23, 62, 1, 'right'],
        [24, 60, 1, 'right'], [24, 48, 4, 'left'],
        [25, 60, 1, 'right'],
        [26, 62, 1, 'right'],
        [27, 64, 1, 'right'],
        [28, 62, 1.5, 'right'], [28, 43, 2, 'left'],
        [29.5, 60, 0.5, 'right'],
        [30, 60, 2, 'right'], [30, 48, 2, 'left'],
      ]),
  },
  {
    id: 'builtin-elise',
    title: 'Für Elise (Hauptthema)',
    composer: 'L. van Beethoven',
    difficulty: 'Leicht',
    bpm: 112,
    description: 'Berühmte Eröffnungsphrase in a-Moll — ideal zum Üben schwarzer & weißer Tasten.',
    build: () =>
      makeStepScore('Für Elise (Hauptthema)', 112, 0.5, [
        [0, 76, 1, 'right'], [1, 75, 1, 'right'],
        [2, 76, 1, 'right'], [3, 75, 1, 'right'], [4, 76, 1, 'right'],
        [5, 71, 1, 'right'], [6, 74, 1, 'right'], [7, 72, 1, 'right'],
        [8, 69, 2.5, 'right'], [8, 45, 1, 'left'], [9, 52, 1, 'left'], [10, 57, 1.5, 'left'],
        [11, 60, 1, 'right'], [12, 64, 1, 'right'], [13, 69, 1, 'right'],
        [14, 71, 2.5, 'right'], [14, 40, 1, 'left'], [15, 52, 1, 'left'], [16, 56, 1.5, 'left'],
        [17, 64, 1, 'right'], [18, 68, 1, 'right'], [19, 71, 1, 'right'],
        [20, 72, 2.5, 'right'], [20, 45, 1, 'left'], [21, 52, 1, 'left'], [22, 57, 1.5, 'left'],
        [23, 64, 1, 'right'], [24, 76, 1, 'right'], [25, 75, 1, 'right'],
        [26, 76, 1, 'right'], [27, 75, 1, 'right'], [28, 76, 1, 'right'],
        [29, 71, 1, 'right'], [30, 74, 1, 'right'], [31, 72, 1, 'right'],
        [32, 69, 2.5, 'right'], [32, 45, 1, 'left'], [33, 52, 1, 'left'], [34, 57, 1.5, 'left'],
        [35, 60, 1, 'right'], [36, 64, 1, 'right'], [37, 69, 1, 'right'],
        [38, 71, 2.5, 'right'], [38, 40, 1, 'left'], [39, 52, 1, 'left'], [40, 56, 1.5, 'left'],
        [41, 64, 1, 'right'], [42, 72, 1, 'right'], [43, 71, 1, 'right'],
        [44, 69, 3.5, 'right'], [44, 45, 1, 'left'], [45, 52, 1, 'left'], [46, 57, 2, 'left'],
      ]),
  },
  {
    id: 'builtin-bach-c',
    title: 'Präludium in C-Dur (BWV 846)',
    composer: 'J. S. Bach',
    difficulty: 'Mittel',
    bpm: 96,
    description: 'Gebrochene Akkorde in beiden Händen — hervorragend für flüssiges Spielgefühl.',
    build: () => {
      const chords: readonly [number, number, number, number, number][] = [
        [48, 52, 55, 60, 64], // C
        [48, 50, 57, 62, 65], // Dm7/C
        [47, 50, 55, 62, 65], // G7/B
        [48, 52, 55, 60, 64], // C
        [48, 52, 57, 64, 69], // Am/C
        [48, 50, 54, 57, 62], // D7/C
        [47, 50, 55, 62, 67], // G/B
        [47, 48, 52, 55, 60], // Cmaj7/B
      ];
      const entries: [number, number, number, 'left' | 'right', number?][] = [];
      chords.forEach((c, bar) => {
        for (let rep = 0; rep < 2; rep++) {
          const base = bar * 16 + rep * 8;
          entries.push([base + 0, c[0], 7.5, 'left', 0.72]);
          entries.push([base + 1, c[1], 6.5, 'left', 0.68]);
          entries.push([base + 2, c[2], 1.4, 'right', 0.76]);
          entries.push([base + 3, c[3], 1.4, 'right', 0.80]);
          entries.push([base + 4, c[4], 1.4, 'right', 0.84]);
          entries.push([base + 5, c[2], 1.4, 'right', 0.74]);
          entries.push([base + 6, c[3], 1.4, 'right', 0.78]);
          entries.push([base + 7, c[4], 1.4, 'right', 0.82]);
        }
      });
      return makeStepScore('Präludium in C-Dur (BWV 846)', 96, 0.25, entries);
    },
  },
  {
    id: 'builtin-moonlight',
    title: 'Mondscheinsonate (1. Satz Intro)',
    composer: 'L. van Beethoven',
    difficulty: 'Mittel',
    bpm: 64,
    description: 'Ausdrucksstarke Triolen in cis-Moll — entspanntes Tempo mit tiefem Bass.',
    build: () => {
      const bars: readonly { bass: number[]; tri: [number, number, number]; mel?: [number, number][] }[] = [
        { bass: [37, 49], tri: [56, 61, 64] },
        { bass: [47], tri: [56, 61, 64] },
        { bass: [45], tri: [57, 61, 64] },
        { bass: [44], tri: [56, 60, 66] },
        { bass: [37, 49], tri: [56, 61, 64], mel: [[9, 68], [11, 68]] },
        { bass: [37, 49], tri: [56, 61, 64], mel: [[0, 68], [9, 68], [11, 68]] },
        { bass: [37, 49], tri: [57, 61, 66], mel: [[0, 69], [6, 69]] },
        { bass: [44], tri: [56, 62, 66], mel: [[0, 68]] },
      ];
      const entries: [number, number, number, 'left' | 'right', number?][] = [];
      bars.forEach((b, barIdx) => {
        const base = barIdx * 12;
        for (const bn of b.bass) {
          entries.push([base, bn, 11.5, 'left', 0.66]);
        }
        for (let t = 0; t < 4; t++) {
          entries.push([base + t * 3 + 0, b.tri[0], 1.1, 'right', 0.62]);
          entries.push([base + t * 3 + 1, b.tri[1], 1.1, 'right', 0.64]);
          entries.push([base + t * 3 + 2, b.tri[2], 1.1, 'right', 0.66]);
        }
        if (b.mel) {
          for (const [offset, note] of b.mel) {
            entries.push([base + offset, note, 3.2, 'right', 0.90]);
          }
        }
      });
      return makeStepScore('Mondscheinsonate (1. Satz Intro)', 64, 1 / 3, entries);
    },
  },
];
