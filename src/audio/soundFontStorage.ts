export interface StoredSoundFontMeta {
  id: string;
  name: string;
  fileName: string;
  sizeBytes: number;
  presetCount: number;
  savedAt: number;
}

export interface StoredSoundFontRecord extends StoredSoundFontMeta {
  buffer: ArrayBuffer;
}

const DB_NAME = 'paperpiano_soundfonts_v1';
const STORE_NAME = 'soundfonts';
const ACTIVE_BANK_KEY = 'paperpiano_active_sf2_id';

function openDb(): Promise<IDBDatabase> {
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
    req.onerror = () => reject(req.error ?? new Error('IndexedDB konnte nicht geöffnet werden.'));
  });
}

export async function saveSoundFontToLibrary(
  record: StoredSoundFontRecord
): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('SoundFont konnte nicht gespeichert werden.'));
    };
  });
}

export async function listStoredSoundFonts(): Promise<StoredSoundFontMeta[]> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        db.close();
        const records = (req.result as StoredSoundFontRecord[]) ?? [];
        const metas = records
          .map(({ id, name, fileName, sizeBytes, presetCount, savedAt }) => ({
            id,
            name,
            fileName,
            sizeBytes,
            presetCount,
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

export async function loadStoredSoundFont(id: string): Promise<StoredSoundFontRecord | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => {
        db.close();
        resolve((req.result as StoredSoundFontRecord | undefined) ?? null);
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

export async function deleteStoredSoundFont(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => {
      db.close();
      if (getLastActiveSoundFontId() === id) {
        setLastActiveSoundFontId(null);
      }
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('SoundFont konnte nicht gelöscht werden.'));
    };
  });
}

export function getLastActiveSoundFontId(): string | null {
  try {
    return localStorage.getItem(ACTIVE_BANK_KEY);
  } catch {
    return null;
  }
}

export function setLastActiveSoundFontId(id: string | null): void {
  try {
    if (id) localStorage.setItem(ACTIVE_BANK_KEY, id);
    else localStorage.removeItem(ACTIVE_BANK_KEY);
  } catch {
    // ignore storage quota errors
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
