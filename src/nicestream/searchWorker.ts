import {
  ArchiveDocMeta,
  matchArchiveFolderFiles,
  parseFullArchiveFolderFiles,
} from './archiveMatcher';
import { isRelevantMusicTrack, rankTracksForSearch, Track } from './types';

export type SearchWorkerRequest =
  | {
      id: number;
      type: 'MATCH_ARCHIVE_FOLDER';
      doc: ArchiveDocMeta;
      meta: Record<string, unknown>;
      files: Array<Record<string, unknown>>;
      effectiveQuery: string;
      hasUserQuery: boolean;
    }
  | {
      id: number;
      type: 'PARSE_FULL_FOLDER';
      identifier: string;
      meta: Record<string, unknown>;
      files: Array<Record<string, unknown>>;
    }
  | {
      id: number;
      type: 'FILTER_AND_RANK';
      tracks: Track[];
      query: string;
    };

export type SearchWorkerResponse =
  | { id: number; ok: true; tracks: Track[] }
  | { id: number; ok: true; folder: { title: string; artist: string; tracks: Track[] } }
  | { id: number; ok: false; error: string };

self.onmessage = (event: MessageEvent<SearchWorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === 'MATCH_ARCHIVE_FOLDER') {
      const tracks = matchArchiveFolderFiles(
        msg.doc,
        msg.meta,
        msg.files,
        msg.effectiveQuery,
        msg.hasUserQuery
      );
      const reply: SearchWorkerResponse = { id: msg.id, ok: true, tracks };
      self.postMessage(reply);
      return;
    }

    if (msg.type === 'PARSE_FULL_FOLDER') {
      const folder = parseFullArchiveFolderFiles(msg.identifier, msg.meta, msg.files);
      const reply: SearchWorkerResponse = { id: msg.id, ok: true, folder };
      self.postMessage(reply);
      return;
    }

    if (msg.type === 'FILTER_AND_RANK') {
      const filtered = msg.query.trim()
        ? msg.tracks.filter((t) => isRelevantMusicTrack(t, msg.query))
        : msg.tracks;
      const ranked = rankTracksForSearch(filtered, msg.query);
      const reply: SearchWorkerResponse = { id: msg.id, ok: true, tracks: ranked };
      self.postMessage(reply);
      return;
    }
  } catch (err) {
    const reply: SearchWorkerResponse = {
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : 'Worker match error',
    };
    self.postMessage(reply);
  }
};
