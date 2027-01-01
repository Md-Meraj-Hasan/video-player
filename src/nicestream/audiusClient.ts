import { filterAndRankInWorker, getSearchThreadCount } from './searchWorkerPool';
import {
  cleanTrackTitle,
  normalizeSearchQuery,
  Track,
} from './types';

const DEFAULT_AUDIUS_BASE = 'https://api.audius.co';
const APP_NAME = 'NiceStream';

// Alternate catalogue labels are folded into the user's existing category buttons.
const CATEGORY_SEARCH_ALIASES: Record<string, string[]> = {
  hindi: ['bollywood', 'hindi film songs', 'indian hindi music', 'film soundtrack', 'hindustani songs'],
  urdu: ['pakistani music', 'urdu songs', 'pakistani songs', 'urdu ghazal', 'pakistani soundtrack', 'south asian music'],
  gazal: ['ghazal', 'ghazals', 'urdu ghazal', 'pakistani ghazal', 'indian ghazal', 'semi classical', 'light classical'],
  ghazal: ['gazal', 'ghazals', 'urdu ghazal', 'pakistani ghazal', 'indian ghazal', 'semi classical'],
  qawwali: ['qawali', 'sufi qawwali', 'sufi music', 'devotional qawwali', 'pakistani qawwali', 'indian qawwali'],
  sufi: ['sufiana', 'sufiyana', 'sufi kalam', 'sufi music', 'qawwali', 'devotional music'],
  album: ['music album', 'audio collection', 'compilation', 'record collection', 'discography'],
  movie: ['film songs', 'original soundtrack', 'ost', 'motion picture soundtrack', 'bollywood soundtrack', 'film music'],
  popular: ['hits', 'chartbusters', 'top songs', 'trending music', 'most played'],
  'hits everygreen': ['evergreen', 'oldies', 'golden oldies', 'classic hits', 'retro hits', 'sadabahar'],
  best90s: ['1990s', '90s hits', 'retro hindi', '90s bollywood', '90s film songs'],
  best20s: ['2000s', '2010s', '2020s', 'modern hindi', 'contemporary indian music'],
  instruments: ['instrumental', 'instrumentals', 'karaoke', 'music only', 'background score', 'classical instrumental'],
};


let cachedHost: string | null = null;

async function fetchWithTimeout(
  url: string,
  timeoutMs = 9000,
  externalSignal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      window.clearTimeout(timer);
      throw new DOMException('Aborted', 'AbortError');
    }
    externalSignal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    // Keep the timeout active until the complete API response body has arrived.
    // Clearing it after headers alone can leave a stalled JSON body hanging forever.
    const body = await response.arrayBuffer();
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } finally {
    window.clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
  }
}

async function resolveAudiusHost(signal?: AbortSignal): Promise<string> {
  if (cachedHost) return cachedHost;
  try {
    const res = await fetchWithTimeout(DEFAULT_AUDIUS_BASE, 5500, signal);
    if (res.ok) {
      const json = (await res.json()) as { data?: unknown };
      if (Array.isArray(json.data)) {
        const host = json.data
          .map((item) => String(item || '').trim())
          .find((h) => h.startsWith('https://'));
        if (host) {
          cachedHost = host.replace(/\/+$/, '');
          return cachedHost;
        }
      }
    }
  } catch {
    // Fall back to default public gateway.
  }
  return DEFAULT_AUDIUS_BASE;
}

async function fetchAudiusResponse(
  base: string,
  buildUrl: (apiBase: string) => string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<{ response: Response; apiBase: string }> {
  try {
    const response = await fetchWithTimeout(buildUrl(base), timeoutMs, signal);
    if (response.ok || base === DEFAULT_AUDIUS_BASE) return { response, apiBase: base };
    cachedHost = null;
  } catch (error) {
    if (base === DEFAULT_AUDIUS_BASE || signal?.aborted) throw error;
    cachedHost = null;
  }

  if (base === DEFAULT_AUDIUS_BASE || signal?.aborted) {
    throw new Error('Audius request failed');
  }
  return {
    response: await fetchWithTimeout(buildUrl(DEFAULT_AUDIUS_BASE), timeoutMs, signal),
    apiBase: DEFAULT_AUDIUS_BASE,
  };
}

function parseAudiusTracks(payload: unknown, apiBase: string): Track[] {
  if (!payload || typeof payload !== 'object') return [];
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];
  const base = apiBase.replace(/\/+$/, '');
  const tracks: Track[] = [];

  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const id = String(item.id || '').trim();
    const rawTitle = String(item.title || '').trim();
    if (!id || !rawTitle) continue;
    if (item.is_streamable === false) continue;

    const title = cleanTrackTitle(rawTitle);
    const user = (item.user && typeof item.user === 'object'
      ? item.user
      : {}) as Record<string, unknown>;
    const artist = String(user.name || user.handle || 'Independent Artist').trim();

    const artwork = (item.artwork && typeof item.artwork === 'object'
      ? item.artwork
      : {}) as Record<string, unknown>;
    const artworkUrl = String(
      artwork['480x480'] || artwork['150x150'] || artwork['1000x1000'] || ''
    ).trim();

    const tags: string[] = [];
    if (typeof item.genre === 'string' && item.genre.trim()) tags.push(item.genre.trim());
    if (typeof item.mood === 'string' && item.mood.trim()) tags.push(item.mood.trim());
    if (typeof item.tags === 'string' && item.tags.trim()) {
      for (const t of item.tags.split(',')) {
        const clean = t.trim();
        if (clean && !tags.includes(clean)) tags.push(clean);
      }
    }

    const encodedId = encodeURIComponent(id);
    const streamUrl = `${base}/v1/tracks/${encodedId}/stream?app_name=${APP_NAME}`;
    const fallbackStreamUrl =
      base !== DEFAULT_AUDIUS_BASE
        ? `${DEFAULT_AUDIUS_BASE}/v1/tracks/${encodedId}/stream?app_name=${APP_NAME}`
        : undefined;

    const playCount = typeof item.play_count === 'number' ? item.play_count : 0;
    const favoriteCount = typeof item.favorite_count === 'number' ? item.favorite_count : 0;

    tracks.push({
      id: `audius:${id}`,
      title,
      artist,
      source: 'audius',
      streamUrl,
      fallbackStreamUrl,
      artworkUrl: artworkUrl || undefined,
      durationSeconds: typeof item.duration === 'number' ? Math.round(item.duration) : 0,
      // Audius stream endpoint does not expose a verified per-track bitrate here.
      // Never advertise 320 kbps unless the source actually reports it.
      quality: 'unknown',
      bitrateKbps: 0,
      formatLabel: 'MP3 · bitrate unverified',
      tags: tags.slice(0, 6),
      license: typeof item.license === 'string' ? item.license : 'Audius Open MP3',
      playCount,
      favoriteCount,
      isMp3: true,
    });
  }

  return tracks;
}

async function fetchAudiusQuery(
  base: string,
  q: string,
  limit: number,
  offset = 0,
  signal?: AbortSignal
): Promise<{ tracks: Track[]; rawCount: number }> {
  const { response: res, apiBase } = await fetchAudiusResponse(
    base,
    (apiBase) => `${apiBase}/v1/tracks/search?query=${encodeURIComponent(q)}&app_name=${APP_NAME}&limit=${limit}&offset=${offset}`,
    9500,
    signal
  );
  if (!res.ok) throw new Error(`Audius HTTP ${res.status}`);
  const json = (await res.json()) as { data?: unknown[] };
  const rawCount = Array.isArray(json.data) ? json.data.length : 0;
  return { tracks: parseAudiusTracks(json, apiBase), rawCount };
}

export interface AudiusArtistProfile {
  id: string;
  name: string;
  handle: string;
  followerCount: number;
  artworkUrl?: string;
}

function parseAudiusArtists(payload: unknown): AudiusArtistProfile[] {
  if (!payload || typeof payload !== 'object') return [];
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];
  const seen = new Set<string>();
  const artists: AudiusArtistProfile[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const id = String(item.id || '').trim();
    const handle = String(item.handle || '').trim();
    const name = String(item.name || handle).trim();
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    const picture = item.profile_picture && typeof item.profile_picture === 'object'
      ? item.profile_picture as Record<string, unknown>
      : {};
    artists.push({
      id,
      name,
      handle,
      followerCount: typeof item.follower_count === 'number' ? item.follower_count : 0,
      artworkUrl: String(picture['480x480'] || picture['150x150'] || '').trim() || undefined,
    });
  }
  return artists;
}

const ARTIST_SEARCH_STOP_WORDS = new Set([
  'song', 'songs', 'music', 'soundtrack', 'original', 'film', 'audio',
  'collection', 'compilation', 'record', 'records', 'discography', 'top',
  'most', 'played', 'hits', 'hit',
]);

function artistSearchTokens(value: string): string[] {
  return [...new Set(value.toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 2 && !ARTIST_SEARCH_STOP_WORDS.has(token)))];
}

export async function searchAudiusArtists(
  category: string,
  signal?: AbortSignal
): Promise<AudiusArtistProfile[]> {
  const base = await resolveAudiusHost(signal);
  const key = category.trim().toLowerCase();
  const queries = [...new Set([category, ...(CATEGORY_SEARCH_ALIASES[key] || [])])].filter(Boolean);
  const settled = await Promise.allSettled(queries.map(async (query) => {
    const { response, apiBase } = await fetchAudiusResponse(
      base,
      (apiBase) => apiBase + '/v1/users/search?query=' + encodeURIComponent(query) + '&app_name=' + APP_NAME + '&limit=20',
      9500,
      signal
    );
    if (!response.ok) throw new Error('Audius artists HTTP ' + response.status);
    return { query, artists: parseAudiusArtists(await response.json()), apiBase };
  }));
  if (settled.length && settled.every((result) => result.status === 'rejected')) {
    const failure = settled.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    throw new Error(failure?.reason instanceof Error ? failure.reason.message : 'All Audius artist search requests failed.');
  }
  const unique = new Map<string, { artist: AudiusArtistProfile; relevance: number }>();
  for (const result of settled) {
    if (result.status !== 'fulfilled') continue;
    const queryTokens = artistSearchTokens(result.value.query);
    for (const artist of result.value.artists) {
      const profileTokens = artistSearchTokens(artist.name + ' ' + artist.handle);
      const profileText = ' ' + profileTokens.join(' ') + ' ';
      const exactPhrase = queryTokens.length > 0 && profileText.includes(' ' + queryTokens.join(' ') + ' ');
      const tokenMatches = queryTokens.filter((token) => profileTokens.includes(token)).length;
      const relevance = (exactPhrase ? 80 : 0) + tokenMatches * 12;
      const current = unique.get(artist.id);
      if (!current || relevance > current.relevance || (relevance === current.relevance && artist.followerCount > current.artist.followerCount)) {
        unique.set(artist.id, { artist, relevance });
      }
    }
  }
  return [...unique.values()]
    .sort((a, b) => b.relevance - a.relevance || b.artist.followerCount - a.artist.followerCount || a.artist.name.localeCompare(b.artist.name))
    .slice(0, 30)
    .map((item) => item.artist);
}

export interface AudiusArtistTracksPage {
  tracks: Track[];
  hasMore: boolean;
}

export async function fetchAudiusArtistTracksPage(
  artistId: string,
  signal?: AbortSignal,
  offset = 0
): Promise<AudiusArtistTracksPage> {
  const base = await resolveAudiusHost(signal);
  const id = encodeURIComponent(artistId);
  const request = async (apiBase: string) => fetchWithTimeout(
    apiBase + '/v1/users/' + id + '/tracks?app_name=' + APP_NAME + '&limit=100&offset=' + Math.max(0, Math.floor(offset)),
    12000,
    signal
  );
  let response: Response;
  let usedBase = base;
  try {
    response = await request(base);
  } catch (error) {
    if (base === DEFAULT_AUDIUS_BASE || signal?.aborted) throw error;
    // A discovered gateway can go offline or fail DNS; retry the public gateway.
    response = await request(DEFAULT_AUDIUS_BASE);
    usedBase = DEFAULT_AUDIUS_BASE;
  }
  if (!response.ok && base !== DEFAULT_AUDIUS_BASE && usedBase !== DEFAULT_AUDIUS_BASE) {
    response = await request(DEFAULT_AUDIUS_BASE);
    usedBase = DEFAULT_AUDIUS_BASE;
  }
  if (!response.ok) throw new Error('Audius artist tracks HTTP ' + response.status);
  const payload = await response.json();
  const rawCount = payload && typeof payload === 'object' && Array.isArray((payload as { data?: unknown }).data)
    ? (payload as { data: unknown[] }).data.length
    : 0;
  return { tracks: parseAudiusTracks(payload, usedBase), hasMore: rawCount === 100 };
}

export async function fetchAudiusArtistTracks(
  artistId: string,
  signal?: AbortSignal,
  offset = 0
): Promise<Track[]> {
  return (await fetchAudiusArtistTracksPage(artistId, signal, offset)).tracks;
}

export interface AudiusPlaylistCollection {
  id: string;
  title: string;
  artist: string;
  trackCount: number;
  artworkUrl?: string;
}

function parseAudiusPlaylistCollections(payload: unknown): AudiusPlaylistCollection[] {
  if (!payload || typeof payload !== 'object') return [];
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];
  const seen = new Set<string>();
  const out: AudiusPlaylistCollection[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const id = String(item.id || '').trim();
    const title = String(item.playlist_name || item.name || '').trim();
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    const user = item.user && typeof item.user === 'object'
      ? item.user as Record<string, unknown>
      : {};
    const artwork = item.artwork && typeof item.artwork === 'object'
      ? item.artwork as Record<string, unknown>
      : {};
    out.push({
      id,
      title,
      artist: String(user.name || user.handle || 'Audius creator').trim(),
      trackCount: typeof item.total_tracks === 'number'
        ? item.total_tracks
        : Array.isArray(item.tracks) ? item.tracks.length : 0,
      artworkUrl: String(artwork['480x480'] || artwork['150x150'] || '').trim() || undefined,
    });
  }
  return out;
}

const PLAYLIST_SEARCH_STOP_WORDS = new Set([
  'song', 'songs', 'music', 'soundtrack', 'original', 'film', 'audio',
  'collection', 'compilation', 'record', 'records', 'discography', 'top',
  'most', 'played', 'hits', 'hit', 'playlist', 'playlists', 'album', 'albums',
]);

function playlistSearchTokens(value: string): string[] {
  return [...new Set(value.toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 2 && !PLAYLIST_SEARCH_STOP_WORDS.has(token)))];
}

export async function searchAudiusPlaylists(
  category: string,
  signal?: AbortSignal
): Promise<AudiusPlaylistCollection[]> {
  const base = await resolveAudiusHost(signal);
  const key = category.trim().toLowerCase();
  const aliases = CATEGORY_SEARCH_ALIASES[key] || [];
  const queries = [...new Set([
    category,
    ...aliases,
    ...(key === 'gazal' ? ['ghazal', 'urdu ghazal', 'pakistani ghazal'] : []),
    ...(key === 'album' ? ['indian music album', 'bollywood album'] : []),
    ...(key === 'movie' ? ['bollywood soundtrack', 'hindi film songs'] : []),
  ])].filter(Boolean);
  const settled = await Promise.allSettled(queries.map(async (query) => {
    const { response } = await fetchAudiusResponse(
      base,
      (apiBase) => `${apiBase}/v1/playlists/search?query=${encodeURIComponent(query)}&app_name=${APP_NAME}&limit=12`,
      9500,
      signal
    );
    if (!response.ok) throw new Error(`Audius playlists HTTP ${response.status}`);
    return { query, playlists: parseAudiusPlaylistCollections(await response.json()) };
  }));
  if (settled.length && settled.every((result) => result.status === 'rejected')) {
    const failure = settled.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    throw new Error(failure?.reason instanceof Error ? failure.reason.message : 'All Audius playlist search requests failed.');
  }
  const unique = new Map<string, { playlist: AudiusPlaylistCollection; relevance: number }>();
  for (const result of settled) {
    if (result.status !== 'fulfilled') continue;
    const queryTokens = playlistSearchTokens(result.value.query);
    for (const playlist of result.value.playlists) {
      const playlistTokens = playlistSearchTokens(playlist.title + ' ' + playlist.artist);
      const playlistText = ' ' + playlistTokens.join(' ') + ' ';
      const exactPhrase = queryTokens.length > 0 && playlistText.includes(' ' + queryTokens.join(' ') + ' ');
      const tokenMatches = queryTokens.filter((token) => playlistTokens.includes(token)).length;
      const relevance = (exactPhrase ? 80 : 0) + tokenMatches * 12;
      const current = unique.get(playlist.id);
      if (!current || relevance > current.relevance || (relevance === current.relevance && playlist.trackCount > current.playlist.trackCount)) {
        unique.set(playlist.id, { playlist, relevance });
      }
    }
  }
  return [...unique.values()]
    .sort((a, b) => b.relevance - a.relevance || b.playlist.trackCount - a.playlist.trackCount || a.playlist.title.localeCompare(b.playlist.title))
    .slice(0, 24)
    .map((item) => item.playlist);
}

export async function fetchAudiusPlaylistTracks(
  playlistId: string,
  signal?: AbortSignal
): Promise<Track[]> {
  const base = await resolveAudiusHost(signal);
  const id = encodeURIComponent(playlistId);
  const allTracks: Track[] = [];
  const seen = new Set<string>();
  const pageSize = 100;
  let offset = 0;
  let usedBase = base;

  // Audius paginates playlist tracks. Keep fetching while the provider returns
  // full pages so large playlists are not silently cut off at the first 100.
  while (true) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const { response, apiBase } = await fetchAudiusResponse(
      usedBase,
      (apiBase) => `${apiBase}/v1/playlists/${id}/tracks?app_name=${APP_NAME}&limit=${pageSize}&offset=${offset}`,
      12000,
      signal
    );
    usedBase = apiBase;
    if (!response.ok) {
      if (allTracks.length) return allTracks;
      throw new Error(`Audius playlist tracks HTTP ${response.status}`);
    }

    const payload = await response.json();
    const rawData = payload && typeof payload === 'object' && Array.isArray((payload as { data?: unknown }).data)
      ? (payload as { data: unknown[] }).data
      : [];
    const pageTracks = parseAudiusTracks(payload, usedBase);
    for (const track of pageTracks) {
      if (seen.has(track.id)) continue;
      seen.add(track.id);
      allTracks.push(track);
    }
    if (rawData.length < pageSize) break;
    offset += pageSize;
  }

  return allTracks;
}

export interface AudiusSearchResult {
  tracks: Track[];
  nextOffset: number;
  hasMore: boolean;
  pagesScanned: number;
}

export interface AudiusSearchOptions {
  startOffset?: number;
  maxAutoPages?: number;
  targetMinMatches?: number;
  limit?: number;
  signal?: AbortSignal;
  onProgress?: (msg: string) => void;
  onPartialTracks?: (tracks: Track[]) => void;
  additionalQueries?: string[];
}

export async function searchAudiusTracksDeep(
  query: string,
  tag?: string,
  options: AudiusSearchOptions = {}
): Promise<AudiusSearchResult> {
  const signal = options.signal;
  const onProgress = options.onProgress;
  const onPartialTracks = options.onPartialTracks;
  const startOffset = Math.max(0, options.startOffset ?? 0);
  const limit = Math.min(Math.max(options.limit ?? 25, 1), 40);

  const base = await resolveAudiusHost(signal);
  const normalizedQ = normalizeSearchQuery(query);
  const cleanTag =
    tag && tag !== 'All' && tag !== 'Archive' && tag !== '320k' ? tag.trim() : '';

  const effectiveFilter = normalizedQ || cleanTag;
  const lowerEffective = effectiveFilter.toLowerCase();

  let queryBatch: string[];
  if (lowerEffective === "sabbir kumar") {
    queryBatch = ["Sabbir Kumar", "sabbir kumar songs"];
  }   else if (lowerEffective === "kishore kumar") {
    queryBatch = ["Kishore Kumar", "kishore kumar songs"];
  }   else if (lowerEffective === "altaf raza") {
    queryBatch = ["Altaf Raza", "altaf raza songs"];
  }   else if (lowerEffective === "agam kumar nigam") {
    queryBatch = ["Agam Kumar Nigam", "agam kumar nigam songs"];
  }   else if (lowerEffective === "sonu nigam") {
    queryBatch = ["Sonu Nigam", "sonu nigam songs"];
  }   else if (lowerEffective === "himesh reshammiya") {
    queryBatch = ["Himesh Reshammiya", "himesh reshammiya songs"];
  }   else if (lowerEffective === "kumar sanu") {
    queryBatch = ["Kumar Sanu", "kumar sanu songs"];
  }   else if (lowerEffective === "udit narayan") {
    queryBatch = ["Udit Narayan", "udit narayan songs"];
  }   else if (lowerEffective === "mohammed rafi") {
    queryBatch = ["Mohammed Rafi", "mohammed rafi songs"];
  }   else if (lowerEffective === "mukesh") {
    queryBatch = ["Mukesh", "mukesh songs"];
  }   else if (lowerEffective === "babul supriyo") {
    queryBatch = ["Babul Supriyo", "babul supriyo songs"];
  }   else if (lowerEffective === "abhijeet bhattacharya") {
    queryBatch = ["Abhijeet Bhattacharya", "abhijeet bhattacharya songs"];
  }   else if (lowerEffective === "mika singh") {
    queryBatch = ["Mika Singh", "mika singh songs"];
  }   else if (lowerEffective === "mohit chauhan") {
    queryBatch = ["Mohit Chauhan", "mohit chauhan songs"];
  }   else if (lowerEffective === "shaan") {
    queryBatch = ["Shaan", "shaan songs"];
  }   else if (lowerEffective === "lucky ali") {
    queryBatch = ["Lucky Ali", "lucky ali songs"];
  } else if (lowerEffective === "younus algohar" || lowerEffective === "younus al gohar" || lowerEffective === "yunus al gohar") {
    queryBatch = ['Younus AlGohar', 'Yunus Al Gohar', 'Younus Al Gohar', 'Younus Gohar'];
  } else if (lowerEffective === "attaullah khan") {
    queryBatch = ["Attaullah Khan", "Attaullah Khan Esakhelvi", "Attaullah Khan Niazi", "Ataullah Khan", "Attaullah Khan songs", "Attaullah Khan ghazals"];
  } else if (!normalizedQ && !cleanTag) {
    queryBatch = [
      'evergreen bollywood',
      'kishore kumar',
      'lata mangeshkar',
      'mohammed rafi',
      'mehdi hassan',
      'ghulam ali',
    ];
  } else if (lowerEffective === 'evergreen' || lowerEffective === 'evergreen bollywood') {
    queryBatch = ['evergreen bollywood', 'kishore kumar', 'lata mangeshkar', 'mohammed rafi', 'kumar sanu', 'old hindi'];
  } else if (lowerEffective === 'pakistani ghazal' || lowerEffective === 'urdu ghazal') {
    queryBatch = ['mehdi hassan', 'ghulam ali', 'farida khanum', 'urdu ghazal'];
  } else if (lowerEffective === 'movie') {
    queryBatch = ['indian movie songs', 'bollywood soundtrack', 'hindi film songs', 'tamil movie songs', 'telugu movie songs', 'malayalam movie songs', 'kannada movie songs', 'punjabi movie songs'];
  } else if (lowerEffective === 'album') {
    queryBatch = ['indian music album', 'bollywood album', 'hindi album songs'];
  } else if (lowerEffective === 'popular') {
    queryBatch = ['popular indian songs', 'bollywood hits', 'popular hindi songs'];
  } else if (lowerEffective === 'hits everygreen') {
    queryBatch = ['evergreen bollywood', 'kishore kumar', 'lata mangeshkar', 'mohammed rafi', 'kumar sanu'];
  } else if (lowerEffective === 'best90s') {
    queryBatch = ['90s bollywood hits', '90s hindi songs', '1990s indian songs'];
  } else if (lowerEffective === 'best20s') {
    queryBatch = ['2000s bollywood songs', '2010s hindi songs', '2020s indian songs'];
  } else if (lowerEffective === 'instruments') {
    queryBatch = ['indian instrumental', 'bollywood instrumental', 'indian classical instrumental'];
  } else if (lowerEffective === 'gazal') {
    queryBatch = ['ghazal', 'urdu ghazal', 'pakistani ghazal', 'indian ghazal', 'attaullah khan', 'attaullah khan niazi', 'chandan dass', 'chandan das', 'anup jalota', 'nayyara noor', 'nayara noor', 'noor jehan', 'nur jahan', 'mehdi hassan', 'ghulam ali', 'jagjit singh', 'pankaj udhas', 'talat aziz', 'farida khanum'];
  } else if (lowerEffective === 'qawwali') {
    queryBatch = ['qawwali', 'pakistani qawwali', 'indian qawwali', 'nusrat fateh ali khan', 'sabri brothers', 'rahat fateh ali khan', 'wadali brothers', 'aziz mian', 'abida parveen'];
  } else if (lowerEffective === 'urdu') {
    queryBatch = ['urdu songs', 'urdu music', 'pakistani urdu songs', 'indian urdu songs', 'mehdi hassan', 'ghulam ali', 'jagjit singh', 'abida parveen', 'farida khanum', 'iqbal bano'];
  } else if (lowerEffective === 'hindi') {
    queryBatch = ['hindi songs', 'indian hindi songs', 'bollywood hindi songs'];
  } else if (lowerEffective === 'ghazal') {
    queryBatch = ['urdu ghazal', 'jagjit singh', 'mehdi hassan', 'ghulam ali'];
  } else if (normalizedQ) {
    // Search the full phrase plus its strongest words independently. Remote
    // providers often tokenize phrase searches too strictly, hiding valid tracks.
    const terms = [...new Set(normalizedQ.split(/\s+/).filter((term) => term.length >= 4))]
      .sort((left, right) => right.length - left.length)
      .slice(0, 2);
    queryBatch = [normalizedQ, ...terms.filter((term) => term !== normalizedQ)];
  } else {
    queryBatch = [cleanTag];
  }

  // Feed AI-discovered titles, aliases, artist/title and album/title variants
  // into the provider itself, not just into the final client-side ranker.
  if (options.additionalQueries?.length || (!normalizedQ && CATEGORY_SEARCH_ALIASES[lowerEffective])) {
    queryBatch = [...new Set([
      ...queryBatch,
      ...(CATEGORY_SEARCH_ALIASES[lowerEffective] || []),
      ...(options.additionalQueries || [])
        .map((value) => normalizeSearchQuery(value))
        .filter((value) => value.length >= 3),
    ])].slice(0, 12);
  }

  const maxAutoPages = options.maxAutoPages ?? (normalizedQ && queryBatch.length === 1 ? 4 : 1);
  const threadCount = getSearchThreadCount();

  const seen = new Set<string>();
  const combined: Track[] = [];
  let firstError: unknown = null;
  let offset = startOffset;
  let pagesScanned = 0;
  let hasMore = true;

  if (queryBatch.length > 1) {
    // Deep-scan every alternate query; page-one-only fallbacks hid valid results.
    const perQuery = Math.max(10, Math.ceil(limit / 2));
    const queryPages = normalizedQ
      ? Math.min(Math.max(options.maxAutoPages ?? 3, 1), 3)
      : Math.min(Math.max(options.maxAutoPages ?? 1, 1), 2);
    const pageJobs = queryBatch.flatMap((q) =>
      Array.from({ length: queryPages }, (_, pageIndex) => ({
        query: q,
        pageOffset: startOffset + pageIndex * perQuery,
      }))
    );
    const settled = await Promise.allSettled(
      pageJobs.map(async ({ query: searchQuery, pageOffset }) => {
        const res = await fetchAudiusQuery(base, searchQuery, perQuery, pageOffset, signal);
        const fresh = res.tracks;
        const unique: Track[] = [];
        for (const t of fresh) {
          if (seen.has(t.id)) continue;
          seen.add(t.id);
          combined.push(t);
          unique.push(t);
        }
        if (unique.length > 0 && !signal?.aborted) onPartialTracks?.(unique);
        return res;
      })
    );
    pagesScanned = queryPages;
    let anyFull = false;
    let anyOk = false;
    for (const r of settled) {
      if (r.status === 'fulfilled') {
        anyOk = true;
        if (r.value.rawCount >= perQuery) anyFull = true;
      } else if (!firstError) {
        firstError = r.reason;
      }
    }
    offset = startOffset + queryPages * perQuery;
    hasMore = anyOk && anyFull;
  } else {
    // Launch offset pages in parallel so Audius deep search finishes in 1 round-trip.
    const singleQ = queryBatch[0];
    const offsets = Array.from({ length: maxAutoPages }, (_, i) => startOffset + i * limit);
    if (offsets.length > 1) {
      onProgress?.(`Scanning ${offsets.length} Audius pages in parallel (${threadCount} threads)...`);
    }
    const settled = await Promise.allSettled(
      offsets.map(async (pageOffset) => {
        const res = await fetchAudiusQuery(base, singleQ, limit, pageOffset, signal);
        const fresh = res.tracks;
        const unique: Track[] = [];
        for (const t of fresh) {
          if (seen.has(t.id)) continue;
          seen.add(t.id);
          combined.push(t);
          unique.push(t);
        }
        if (unique.length > 0 && !signal?.aborted) onPartialTracks?.(unique);
        return res;
      })
    );
    pagesScanned = offsets.length;
    offset = startOffset + offsets.length * limit;
    let anyFullLast = false;
    let anyOk = false;
    for (let i = 0; i < settled.length; i += 1) {
      const r = settled[i];
      if (r.status === 'fulfilled') {
        anyOk = true;
        if (r.value.rawCount >= limit) anyFullLast = true;
      } else if (!firstError) {
        firstError = r.reason;
      }
    }
    hasMore = anyOk && anyFullLast;
  }

  // Fallback for multi-word Roman-Hindi titles and artist typos (e.g. "ajit jalota" -> "jalota", "chandan dass" -> "chandan das").
  const words = normalizedQ.split(/\s+/).filter((w) => w.length >= 2);
  if (startOffset === 0 && combined.length < 4 && words.length >= 2 && !signal?.aborted) {
    const genericWords = new Set(['kumar', 'singh', 'khan', 'shah', 'begum', 'song', 'songs', 'music', 'hindi', 'urdu', 'ghazal']);
    const distinctive = words
      .filter((w) => w.length >= 4 && !genericWords.has(w))
      .sort((a, b) => b.length - a.length)[0];
    const fallbackQueries = [
      words.slice(0, 2).join(' '),
      words.join(''),
      ...(distinctive ? [distinctive] : []),
    ].filter((fq, idx, arr) => fq !== normalizedQ && arr.indexOf(fq) === idx);
    await Promise.allSettled(
      fallbackQueries.map(async (fq) => {
        const res = await fetchAudiusQuery(base, fq, 20, 0, signal);
        const fresh = res.tracks;
        const unique: Track[] = [];
        for (const t of fresh) {
          if (seen.has(t.id)) continue;
          seen.add(t.id);
          combined.push(t);
          unique.push(t);
        }
        if (unique.length > 0 && !signal?.aborted) onPartialTracks?.(unique);
      })
    );
  }

  if (combined.length === 0 && firstError && !signal?.aborted) {
    throw firstError instanceof Error ? firstError : new Error('Audius search failed');
  }

  const ranked = signal?.aborted
    ? combined
    : await filterAndRankInWorker(combined, effectiveFilter, signal);

  return {
    tracks: ranked,
    nextOffset: offset,
    hasMore,
    pagesScanned,
  };
}

export async function searchAudiusTracks(
  query: string,
  tag?: string,
  limit = 24,
  signal?: AbortSignal
): Promise<Track[]> {
  const res = await searchAudiusTracksDeep(query, tag, { limit, signal });
  return res.tracks;
}
