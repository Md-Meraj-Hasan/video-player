import { Playlist, Track } from './types';

const FAVORITES_KEY = 'nicestream_favorites_v1';
const HISTORY_KEY = 'nicestream_history_v1';
const PLAYLISTS_KEY = 'nicestream_playlists_v1';
const DOWNLOAD_META_KEY = 'nicestream_downloads_meta_v1';
const THEME_KEY = 'nicestream_theme_v1';

const IDB_NAME = 'nicestream_audio_cache';
const IDB_STORE = 'blobs';

export function getTrackCacheKey(track: Track): string {
  return `${track.source}:${track.id}`;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage quota full or unavailable.
  }
}

export function loadTheme(): 'dark' | 'light' {
  const saved = localStorage.getItem(THEME_KEY);
  return saved === 'light' ? 'light' : 'dark';
}

export function saveTheme(theme: 'dark' | 'light'): void {
  localStorage.setItem(THEME_KEY, theme);
}

export function loadFavorites(): Track[] {
  return readJson<Track[]>(FAVORITES_KEY, []);
}

export function saveFavorites(tracks: Track[]): void {
  writeJson(FAVORITES_KEY, tracks);
}

export function loadHistory(): Track[] {
  return readJson<Track[]>(HISTORY_KEY, []);
}

export function saveHistory(tracks: Track[]): void {
  writeJson(HISTORY_KEY, tracks.slice(0, 50));
}

export function loadPlaylists(): Playlist[] {
  return readJson<Playlist[]>(PLAYLISTS_KEY, []);
}

export function savePlaylists(playlists: Playlist[]): void {
  writeJson(PLAYLISTS_KEY, playlists);
}

export function loadDownloadMeta(): Track[] {
  return readJson<Track[]>(DOWNLOAD_META_KEY, []);
}

export function saveDownloadMeta(tracks: Track[]): void {
  writeJson(DOWNLOAD_META_KEY, tracks);
}

function openCacheDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB unavailable'));
  });
}

export async function cacheTrackOffline(track: Track): Promise<Track> {
  const urls = [
    track.streamUrl,
    ...(track.fallbackStreamUrl && track.fallbackStreamUrl !== track.streamUrl
      ? [track.fallbackStreamUrl]
      : []),
  ];
  let lastErr: unknown;
  for (const url of urls) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (blob.size === 0) throw new Error('Audio stream returned empty data.');
      const db = await openCacheDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(blob, getTrackCacheKey(track));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('Failed to store offline audio.'));
      });
      db.close();
      return {
        ...track,
        addedAtMs: Date.now(),
        cachedSizeBytes: blob.size,
      };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error
    ? lastErr
    : new Error('Offline caching failed (remote host may restrict browser downloads).');
}

export async function getCachedBlobUrl(track: Track): Promise<string | null> {
  try {
    const db = await openCacheDb();
    const blob = await new Promise<Blob | undefined>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(getTrackCacheKey(track));
      req.onsuccess = () => resolve(req.result as Blob | undefined);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (!blob || blob.size === 0) {
      // Keep previously cached tracks playable after upgrading to provider-safe keys.
      const legacyDb = await openCacheDb();
      const legacyBlob = await new Promise<Blob | undefined>((resolve, reject) => {
        const tx = legacyDb.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(track.id);
        req.onsuccess = () => resolve(req.result as Blob | undefined);
        req.onerror = () => reject(req.error);
      });
      legacyDb.close();
      if (!legacyBlob || legacyBlob.size === 0) return null;
      const migrateDb = await openCacheDb();
      await new Promise<void>((resolve, reject) => {
        const tx = migrateDb.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(legacyBlob, getTrackCacheKey(track));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      migrateDb.close();
      return URL.createObjectURL(legacyBlob);
    }
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

export async function deleteCachedTrack(track: Track): Promise<void> {
  try {
    const db = await openCacheDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(getTrackCacheKey(track));
      tx.objectStore(IDB_STORE).delete(track.id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore missing entry.
  }
}
