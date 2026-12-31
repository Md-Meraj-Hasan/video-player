import { fetchArchiveFolderTracks, searchArchiveTracksDeep } from './archiveClient';
import { searchAudiusTracksDeep } from './audiusClient';
import {
  cleanTrackTitle,
  compactAlphaNum,
  expandSearchTerms,
  isNonOriginalVersion,
  Track,
} from './types';

const GENERIC_ARTIST_RE =
  /^(archival recording|unknown|various|various artists|admin|bhojpurigeetmala|khushiji|lakshman ragde|sangeet wala|ashwani kumar)$/i;

const NOISE_TITLE_RE =
  /\b(return of hanuman|skyfall|adele|quran|surah|sermon|interview|podcast|uscourts|sholawat)\b/i;

function titleTokens(raw: string): string[] {
  return expandSearchTerms(cleanTrackTitle(raw)).filter((t) => t.length >= 2);
}

/**
 * Returns true when candidateTitle is essentially the same song (cover, remix, live, bitrate copy)
 * as a seed title or the user's searched song title.
 */
export function isDuplicateSongTitle(
  candidateTitle: string,
  refTitle: string
): boolean {
  const cClean = compactAlphaNum(cleanTrackTitle(candidateTitle));
  const rClean = compactAlphaNum(cleanTrackTitle(refTitle));
  if (!cClean || !rClean) return false;
  if (cClean === rClean) return true;
  if (rClean.length >= 6 && cClean.includes(rClean)) return true;
  if (cClean.length >= 6 && rClean.includes(cClean)) return true;

  const cTokens = titleTokens(candidateTitle);
  const rTokens = titleTokens(refTitle);
  if (rTokens.length >= 2 && cTokens.length >= 2) {
    const cSet = new Set(cTokens);
    let overlap = 0;
    for (const tok of rTokens) {
      if (cSet.has(tok)) overlap += 1;
    }
    const minLen = Math.min(cTokens.length, rTokens.length);
    if (overlap >= minLen && overlap >= 2) return true;
    if (rTokens.length >= 3 && overlap / rTokens.length >= 0.7) return true;
  }
  return false;
}

function extractCleanArtistQuery(track: Track): string {
  const candidates = [track.artist, ...track.tags].filter(Boolean);
  for (const raw of candidates) {
    let cleaned = raw
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\b(au\d+|vol\.?\s*\d+|part\s*\d+|best of|old songs of|evergreen|songs of|bhajans?|ghazals?|collection|album version|full album|mp3|jukebox)\b/gi, ' ')
      .replace(/[-_:|]+/g, ' ')
      .replace(/\b\d+\b/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
    if (!cleaned || cleaned.length < 3 || cleaned.length > 40) continue;
    if (GENERIC_ARTIST_RE.test(cleaned)) continue;
    // Skip pure generic category labels
    if (/^(archive|mp3|audio|music|hindi|urdu|indian|pakistan|classical|folk)$/i.test(cleaned)) {
      continue;
    }
    return cleaned;
  }
  return '';
}

function detectRelatedMood(track: Track): { query: string; tag?: string } {
  const hay = `${track.title} ${track.artist} ${track.tags.join(' ')}`.toLowerCase();
  if (/(qawwali|nusrat|sabri|abida|sufi|dhamal|kalam)/.test(hay)) {
    return { query: '', tag: 'Qawwali' };
  }
  if (/(bhajan|aarti|krishna|ram|shiv|jalota|shyam|devotional)/.test(hay)) {
    return { query: 'anup jalota bhajan', tag: undefined };
  }
  if (/(ghazal|mehdi hassan|ghulam ali|jagjit|farida khanum|chandan|pankaj udhas|attaullah|ataullah|iqbal bano|talat|begum akhtar)/.test(hay)) {
    return { query: '', tag: 'Ghazal' };
  }
  return { query: '', tag: 'Evergreen' };
}

function shuffleSlice<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export async function fetchRelatedTracks(
  seed: Track,
  existingQueue: Track[],
  searchedQuery: string,
  signal?: AbortSignal
): Promise<Track[]> {
  const seenIds = new Set<string>(existingQueue.map((t) => t.id));
  const seenUrls = new Set<string>(existingQueue.map((t) => t.streamUrl));
  seenIds.add(seed.id);
  seenUrls.add(seed.streamUrl);

  const excludeTitles = [
    seed.title,
    ...existingQueue.map((t) => t.title),
  ];
  const cleanSearch = searchedQuery.trim();
  const isDuplicateOfSeedOrSearch = (t: Track): boolean => {
    if (NOISE_TITLE_RE.test(`${t.title} ${t.artist}`)) return true;
    if (t.isMp3 === false || t.quality === 'flac') return true;
    if (t.durationSeconds > 0 && t.durationSeconds < 30) return true;
    if (seenIds.has(t.id) || seenUrls.has(t.streamUrl)) return true;
    for (const ref of excludeTitles) {
      if (isDuplicateSongTitle(t.title, ref)) return true;
    }
    // Only filter out duplicates of searchedQuery if the search looked like a song title
    // (not if the user simply searched an artist name like "mehdi hassan").
    const seedArtistLower = seed.artist.toLowerCase();
    const qLower = cleanSearch.toLowerCase();
    const searchIsSongTitle =
      qLower.length >= 4 &&
      !seedArtistLower.includes(qLower) &&
      !qLower.includes(seedArtistLower.split(/\s+/)[0] || '__none__');
    if (searchIsSongTitle && isDuplicateSongTitle(t.title, cleanSearch)) {
      return true;
    }
    return false;
  };

  const results: Track[] = [];
  const pushUnique = (list: Track[]) => {
    // Keep original recordings ahead of feat/remix/cover/alternate edits in Up Next.
    const prioritized = [...list].sort(
      (a, b) => Number(isNonOriginalVersion(a)) - Number(isNonOriginalVersion(b))
    );
    for (const t of prioritized) {
      if (isDuplicateOfSeedOrSearch(t)) continue;
      seenIds.add(t.id);
      seenUrls.add(t.streamUrl);
      excludeTitles.push(t.title);
      results.push(t);
    }
  };

  // Run same-album folder lookup and same-artist lookup in parallel for instant radio loading.
  const artistQuery = extractCleanArtistQuery(seed);
  const folderPromise =
    seed.source === 'archive' &&
    seed.archiveIdentifier &&
    (seed.archiveFileCount ?? 0) > 1
      ? fetchArchiveFolderTracks(seed.archiveIdentifier, signal)
          .then((res) => shuffleSlice(res.tracks).slice(0, 14))
          .catch(() => [] as Track[])
      : Promise.resolve([] as Track[]);

  const artistAudiusPromise = artistQuery
    ? searchAudiusTracksDeep(artistQuery, undefined, {
        maxAutoPages: 1,
        limit: 18,
        signal,
      })
        .then((r) => r.tracks)
        .catch(() => [] as Track[])
    : Promise.resolve([] as Track[]);

  const artistArchivePromise = artistQuery
    ? searchArchiveTracksDeep(artistQuery, undefined, {
        startPage: 1,
        maxAutoPages: 1,
        rowsPerPage: 10,
        targetMinMatches: 8,
        signal,
      })
        .then((r) => r.tracks)
        .catch(() => [] as Track[])
    : Promise.resolve([] as Track[]);

  const [folderTracks, artistAudius, artistArchive] = await Promise.all([
    folderPromise,
    artistAudiusPromise,
    artistArchivePromise,
  ]);

  if (signal?.aborted) return [];

  // Prefer fresh songs from the same artist/album folder first, then same-artist tracks across both sources.
  pushUnique(folderTracks);
  pushUnique(shuffleSlice([...artistAudius, ...artistArchive]));

  // Mood/genre fallback ensures Related Radio always has rich, distinct next songs.
  if (results.length < 8 && !signal?.aborted) {
    const mood = detectRelatedMood(seed);
    const [moodAudius, moodArchive] = await Promise.all([
      searchAudiusTracksDeep(mood.query, mood.tag, {
        maxAutoPages: 1,
        limit: 20,
        signal,
      })
        .then((r) => r.tracks)
        .catch(() => [] as Track[]),
      searchArchiveTracksDeep(mood.query, mood.tag, {
        startPage: 1,
        maxAutoPages: 1,
        rowsPerPage: 12,
        targetMinMatches: 10,
        signal,
      })
        .then((r) => r.tracks)
        .catch(() => [] as Track[]),
    ]);
    if (!signal?.aborted) {
      pushUnique(shuffleSlice([...moodAudius, ...moodArchive]));
    }
  }

  return results.slice(0, 20);
}
