export interface SongMetadataCandidate {
  title: string;
  artist: string;
  album: string;
  aliases: string[];
  confidence: number;
}

export interface SongMetadataResult {
  originalQuery: string;
  candidates: SongMetadataCandidate[];
  queries: string[];
  sources: Array<{ title: string; url: string }>;
  searchEntryPoint?: string | null;
  webSearchQueries: string[];
}

const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;
const API_BASE = String(env?.VITE_NICESTREAM_METADATA_API_URL || '').trim().replace(/\/+$/, '');

export function isSongMetadataDiscoveryEnabled(): boolean {
  return Boolean(API_BASE);
}

export async function discoverSongMetadata(
  query: string,
  signal?: AbortSignal
): Promise<SongMetadataResult | null> {
  const cleanQuery = query.trim();
  if (!API_BASE || cleanQuery.length < 3) return null;

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 12_000);
  const abort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', abort, { once: true });

  try {
    const response = await fetch(`${API_BASE}/api/song-metadata`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query: cleanQuery }),
      signal: controller.signal,
    });
    const payload = (await response.json().catch(() => ({}))) as Partial<SongMetadataResult> & { error?: string };
    if (!response.ok) throw new Error(payload.error || `Metadata API HTTP ${response.status}`);
    const candidates = Array.isArray(payload.candidates)
      ? payload.candidates.filter((item): item is SongMetadataCandidate =>
          Boolean(item && typeof item.title === 'string' && item.title.trim())
        )
      : [];
    if (candidates.length === 0) return null;

    return {
      originalQuery: cleanQuery,
      candidates: candidates.slice(0, 4),
      queries: Array.isArray(payload.queries)
        ? payload.queries.filter((item): item is string => typeof item === 'string').slice(0, 8)
        : [],
      sources: Array.isArray(payload.sources)
        ? payload.sources.filter((item) =>
            Boolean(item && typeof item.title === 'string' && typeof item.url === 'string')
          ).slice(0, 5)
        : [],
      searchEntryPoint: typeof payload.searchEntryPoint === 'string' ? payload.searchEntryPoint : null,
      webSearchQueries: Array.isArray(payload.webSearchQueries)
        ? payload.webSearchQueries.filter((item): item is string => typeof item === 'string').slice(0, 5)
        : [],
    };
  } catch (error) {
    if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return null;
    // Keep provider search running, but let the UI expose why metadata discovery failed.
    throw error instanceof Error ? error : new Error('Unknown metadata API error');
  } finally {
    window.clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

export function getCanonicalSongSearchQuery(result: SongMetadataResult | null): string {
  if (!result?.candidates.length) return '';
  const best = [...result.candidates].sort((a, b) => b.confidence - a.confidence)[0];
  // Search providers index song titles more consistently than combined title + singer strings.
  // Keeping the singer out also prevents the strict local relevance filter rejecting valid title matches.
  return best.title.trim();
}
