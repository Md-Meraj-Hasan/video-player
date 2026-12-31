import {
  ArchiveDocMeta,
  matchArchiveFolderFiles,
  parseFullArchiveFolderFiles,
} from './archiveMatcher';
import type { SearchWorkerRequest, SearchWorkerResponse } from './searchWorker';
import { isRelevantMusicTrack, rankTracksForSearch, Track } from './types';

type SearchWorkerPayload = SearchWorkerRequest extends infer U
  ? U extends SearchWorkerRequest
    ? Omit<U, 'id'>
    : never
  : never;

interface PendingTask {
  resolve: (value: SearchWorkerResponse) => void;
  reject: (reason?: unknown) => void;
  workerIdx: number;
}

class SearchWorkerPool {
  private workers: Worker[] = [];
  private inFlightCounts: number[] = [];
  private pending = new Map<number, PendingTask>();
  private nextId = 1;
  private initialized = false;

  private ensureInit(): void {
    if (this.initialized) return;
    this.initialized = true;
    if (typeof window === 'undefined' || typeof Worker === 'undefined') return;

    const hw = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
    const size = Math.min(6, Math.max(2, hw));

    for (let i = 0; i < size; i += 1) {
      try {
        const worker = new Worker(new URL('./searchWorker.ts', import.meta.url), {
          type: 'module',
        });
        const idx = this.workers.length;
        worker.onmessage = (event: MessageEvent<SearchWorkerResponse>) => {
          const data = event.data;
          const task = this.pending.get(data.id);
          if (!task) return;
          this.pending.delete(data.id);
          this.inFlightCounts[task.workerIdx] = Math.max(
            0,
            this.inFlightCounts[task.workerIdx] - 1
          );
          task.resolve(data);
        };
        worker.onerror = () => {
          // Reject any pending tasks on this worker so callers can fall back cleanly.
          for (const [id, task] of this.pending.entries()) {
            if (task.workerIdx === idx) {
              this.pending.delete(id);
              this.inFlightCounts[idx] = Math.max(0, this.inFlightCounts[idx] - 1);
              task.reject(new Error('Search worker failed'));
            }
          }
        };
        this.workers.push(worker);
        this.inFlightCounts.push(0);
      } catch {
        break;
      }
    }
  }

  public getThreadCount(): number {
    this.ensureInit();
    return this.workers.length > 0 ? this.workers.length : 1;
  }

  private pickLeastBusyWorker(): number {
    let bestIdx = 0;
    let bestLoad = this.inFlightCounts[0] ?? 0;
    for (let i = 1; i < this.workers.length; i += 1) {
      if (this.inFlightCounts[i] < bestLoad) {
        bestLoad = this.inFlightCounts[i];
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  public dispatch(
    payload: SearchWorkerPayload,
    signal?: AbortSignal
  ): Promise<SearchWorkerResponse> | null {
    this.ensureInit();
    if (this.workers.length === 0) return null;
    if (signal?.aborted) {
      return Promise.reject(new DOMException('Aborted', 'AbortError'));
    }

    const id = this.nextId++;
    const workerIdx = this.pickLeastBusyWorker();
    const worker = this.workers[workerIdx];

    return new Promise<SearchWorkerResponse>((resolve, reject) => {
      const cleanupAbort = () => {
        if (signal) signal.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        const task = this.pending.get(id);
        if (task) {
          this.pending.delete(id);
          this.inFlightCounts[task.workerIdx] = Math.max(
            0,
            this.inFlightCounts[task.workerIdx] - 1
          );
        }
        cleanupAbort();
        reject(new DOMException('Aborted', 'AbortError'));
      };

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      this.pending.set(id, {
        workerIdx,
        resolve: (res) => {
          cleanupAbort();
          resolve(res);
        },
        reject: (err) => {
          cleanupAbort();
          reject(err);
        },
      });
      this.inFlightCounts[workerIdx] += 1;

      try {
        worker.postMessage({ ...payload, id } as SearchWorkerRequest);
      } catch (err) {
        this.pending.delete(id);
        this.inFlightCounts[workerIdx] = Math.max(0, this.inFlightCounts[workerIdx] - 1);
        cleanupAbort();
        reject(err);
      }
    });
  }
}

const pool = new SearchWorkerPool();

export function getSearchThreadCount(): number {
  return pool.getThreadCount();
}

export async function matchArchiveFolderInWorker(
  doc: ArchiveDocMeta,
  meta: Record<string, unknown>,
  files: Array<Record<string, unknown>>,
  effectiveQuery: string,
  hasUserQuery: boolean,
  signal?: AbortSignal
): Promise<Track[]> {
  try {
    const promise = pool.dispatch(
      {
        type: 'MATCH_ARCHIVE_FOLDER',
        doc,
        meta,
        files,
        effectiveQuery,
        hasUserQuery,
      },
      signal
    );
    if (promise) {
      const res = await promise;
      if (res.ok && 'tracks' in res) return res.tracks;
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
  }
  return matchArchiveFolderFiles(doc, meta, files, effectiveQuery, hasUserQuery);
}

export async function parseFullFolderInWorker(
  identifier: string,
  meta: Record<string, unknown>,
  files: Array<Record<string, unknown>>,
  signal?: AbortSignal
): Promise<{ title: string; artist: string; tracks: Track[] }> {
  try {
    const promise = pool.dispatch(
      {
        type: 'PARSE_FULL_FOLDER',
        identifier,
        meta,
        files,
      },
      signal
    );
    if (promise) {
      const res = await promise;
      if (res.ok && 'folder' in res) return res.folder;
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
  }
  return parseFullArchiveFolderFiles(identifier, meta, files);
}

export async function filterAndRankInWorker(
  tracks: Track[],
  query: string,
  signal?: AbortSignal
): Promise<Track[]> {
  try {
    const promise = pool.dispatch(
      {
        type: 'FILTER_AND_RANK',
        tracks,
        query,
      },
      signal
    );
    if (promise) {
      const res = await promise;
      if (res.ok && 'tracks' in res) return res.tracks;
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
  }
  const filtered = query.trim()
    ? tracks.filter((t) => isRelevantMusicTrack(t, query))
    : tracks;
  return rankTracksForSearch(filtered, query);
}
