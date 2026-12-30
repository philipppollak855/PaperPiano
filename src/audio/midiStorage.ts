import type { ScheduledNoteEvent } from '../logic/partnerVisualizer';

export type StoredMidiSource = 'upload' | 'recording';

export interface StoredMidiMeta {
  id: string;
  title: string;
  fileName: string;
  source: StoredMidiSource;
  durationMs: number;
  noteCount: number;
  bpm: number;
  sizeBytes: number;
  savedAt: number;
}

export interface StoredMidiRecord extends StoredMidiMeta {
  notes: ScheduledNoteEvent[];
  midiBuffer: ArrayBuffer;
}

const DB_NAME = 'paperpiano_midi_library_v1';
const STORE_NAME = 'midis';

function openMidiDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB ist in diesem Browser nicht verfügbar.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('MIDI-Speicher konnte nicht geöffnet werden.'));
  });
}

export async function saveMidiToLibrary(record: StoredMidiRecord): Promise<void> {
  const db = await openMidiDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('MIDI-Datei konnte nicht gespeichert werden.'));
    };
  });
}

export async function listStoredMidis(): Promise<StoredMidiMeta[]> {
  try {
    const db = await openMidiDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        db.close();
        const records = (req.result as StoredMidiRecord[]) ?? [];
        const metas: StoredMidiMeta[] = records
          .map(({ id, title, fileName, source, durationMs, noteCount, bpm, sizeBytes, savedAt }) => ({
            id,
            title,
            fileName,
            source,
            durationMs,
            noteCount,
            bpm,
            sizeBytes,
            savedAt,
          }))
          .sort((a, b) => b.savedAt - a.savedAt);
        resolve(metas);
      };
      req.onerror = () => {
        db.close();
        reject(req.error);
      };
    });
  } catch {
    return [];
  }
}

export async function loadStoredMidi(id: string): Promise<StoredMidiRecord | null> {
  try {
    const db = await openMidiDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => {
        db.close();
        resolve((req.result as StoredMidiRecord | undefined) ?? null);
      };
      req.onerror = () => {
        db.close();
        reject(req.error);
      };
    });
  } catch {
    return null;
  }
}

export async function deleteStoredMidi(id: string): Promise<void> {
  const db = await openMidiDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('MIDI-Datei konnte nicht gelöscht werden.'));
    };
  });
}

export function formatDurationMs(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
