import {
  ARCHIVE_BASE,
  ArchiveDocMeta,
  readArchiveString,
} from './archiveMatcher';
import {
  filterAndRankInWorker,
  getSearchThreadCount,
  matchArchiveFolderInWorker,
  parseFullFolderInWorker,
} from './searchWorkerPool';
import { expandQueryVariants, normalizeSearchQuery, Track } from './types';

async function fetchWithTimeout(
  url: string,
  timeoutMs = 10000,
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
    return await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
  } finally {
    window.clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
  }
}

function buildQuery(query: string, tag?: string): string {
  const cleanQ = normalizeSearchQuery(query).replace(/"/g, '');
  const cleanTag = (tag || '').trim().replace(/"/g, '');
  const skipTags = new Set(['all', 'archive', '320k']);
  const useTag = cleanTag && !skipTags.has(cleanTag.toLowerCase());

  const parts = [
    'mediatype:(audio)',
    '-identifier:(gov.uscourts)',
    '-title:(quran OR interview OR podcast OR lecture OR sermon OR sholawat)',
  ];

  const effectiveLower = (cleanQ || cleanTag).toLowerCase();

  const artistTag = !cleanQ ? ["sabbir kumar","kishore kumar","altaf raza","agam kumar nigam","sonu nigam","himesh reshammiya","kumar sanu","udit narayan","mohammed rafi","mukesh","babul supriyo","abhijeet bhattacharya","mika singh","mohit chauhan","shaan","lucky ali"].find((name) => name === effectiveLower) : undefined;
  if (artistTag) {
    const artistPhrase = artistTag.replace(/\\s+/g, ' ');
    parts.push(`(title:("${artistPhrase}") OR creator:("${artistPhrase}") OR subject:("${artistPhrase}"))`);
    return parts.join(' AND ');
  }

  if (!cleanQ && ['gazal', 'qawwali', 'urdu'].includes(effectiveLower)) {
    if (effectiveLower === 'gazal') {
      parts.push('(title:(ghazal OR "attaullah khan" OR "attaullah khan niazi" OR "chandan dass" OR "chandan das" OR "anup jalota" OR "nayyara noor" OR "nayara noor" OR "noor jehan" OR "nur jahan" OR "mehdi hassan" OR "ghulam ali" OR "jagjit singh" OR "farida khanum" OR "iqbal bano" OR "abida parveen" OR "pankaj udhas" OR "talat aziz" OR "hariharan") OR creator:("attaullah khan" OR "chandan dass" OR "chandan das" OR "anup jalota" OR "nayyara noor" OR "nayara noor" OR "noor jehan" OR "nur jahan" OR "mehdi hassan" OR "ghulam ali" OR "jagjit singh" OR "pankaj udhas" OR "talat aziz") OR subject:(ghazal))');
    } else if (effectiveLower === 'qawwali') {
      parts.push('(title:(qawwali OR "nusrat fateh ali khan" OR "sabri brothers" OR "rahat fateh ali khan" OR "aziz mian" OR "abida parveen" OR "wadali brothers" OR "hans raj hans" OR "sonu nigam") OR creator:("nusrat fateh ali khan" OR "sabri brothers" OR "wadali brothers" OR "abida parveen") OR subject:(qawwali))');
    } else {
      parts.push('(title:(urdu OR "urdu songs" OR "urdu ghazal" OR "urdu poetry" OR "mehdi hassan" OR "ghulam ali" OR "nusrat fateh ali khan" OR "jagjit singh" OR "farida khanum" OR "iqbal bano" OR "abida parveen" OR "ghulam ali" OR "ustad amanat ali") OR creator:("mehdi hassan" OR "ghulam ali" OR "jagjit singh" OR "farida khanum" OR "iqbal bano" OR "abida parveen" OR "ustad amanat ali") OR subject:(urdu))');
    }
    return parts.join(' AND ');
  }

  if (!cleanQ && (effectiveLower === 'pakistani ghazal' || effectiveLower === 'urdu ghazal')) {
    parts.push(
      '(title:("mehdi hassan" OR "ghulam ali" OR "farida khanum" OR "iqbal bano" OR "abida parveen" OR "urdu ghazal" OR "pakistani ghazal") OR creator:("mehdi hassan" OR "ghulam ali" OR "farida khanum" OR "iqbal bano"))'
    );
    return parts.join(' AND ');
  }

  // Search every useful Internet Archive metadata field. The old multi-word
  // expression was unfielded, so IA often matched album/movie records but missed
  // records whose indexed title/creator/subject contained the actual song name.
  if (cleanQ) {
    const words = cleanQ.split(/\s+/).filter((w) => w.length >= 2);
    const phrase = `"${cleanQ}"`;
    const variantsFor = (word: string) => {
      const variants = expandQueryVariants(word);
      return variants.length > 1
        ? `(${variants.map((v) => `"${v}"`).join(' OR ')})`
        : `"${word}"`;
    };
    const wordGroups = words.map(variantsFor);
    const allWords = wordGroups.length > 1 ? `(${wordGroups.join(' AND ')})` : (wordGroups[0] || phrase);
    const phraseOrWords = `(${phrase} OR ${allWords})`;
    parts.push(
      `(title:${phraseOrWords} OR creator:${phraseOrWords} OR subject:${phraseOrWords} OR description:${phraseOrWords})`
    );
    return parts.join(' AND ');
  }

  if (!cleanQ && effectiveLower === 'movie') {
    parts.push(
      '(title:(bollywood OR "hindi film" OR "indian movie" OR "indian cinema" OR soundtrack OR "film songs" OR "movie songs" OR tollywood OR kollywood OR mollywood OR sandalwood OR "tamil film" OR "telugu film" OR "malayalam film" OR "kannada film" OR "marathi film" OR "bengali film" OR "punjabi film") OR subject:(bollywood OR "indian cinema" OR soundtrack OR "film songs" OR "movie songs" OR tollywood OR kollywood OR mollywood OR sandalwood))'
    );
    return parts.join(' AND ');
  }

  if (!cleanQ && effectiveLower === 'evergreen') {
    parts.push(
      '(title:("evergreen" OR "kishore kumar" OR "lata mangeshkar" OR "mohammed rafi" OR "mohd rafi" OR "mukesh" OR "asha bhosle" OR "kumar sanu" OR "udit narayan" OR "alka yagnik" OR "old hindi" OR "sadabahar") OR creator:("kishore kumar" OR "lata mangeshkar" OR "mohammed rafi" OR "mukesh" OR "asha bhosle" OR "kumar sanu" OR "udit narayan" OR "alka yagnik"))'
    );
    return parts.join(' AND ');
  }

  if (useTag && cleanTag.toLowerCase() !== 'pakistani ghazal') {
    if (cleanTag.toLowerCase() === 'gazal') {
      parts.push(
        '(title:(ghazal OR "mehdi hassan" OR "ghulam ali" OR "jagjit singh" OR "farida khanum") OR subject:(ghazal))'
      );
    } else if (cleanTag.toLowerCase() === 'hits everygreen') {
      parts.push(
        '(title:(evergreen OR sadabahar OR kishore OR lata OR rafi OR mukesh OR "asha bhosle" OR "kumar sanu" OR "udit narayan" OR "alka yagnik" OR "old hindi") OR subject:(evergreen OR bollywood))'
      );
    } else if (cleanTag.toLowerCase() === 'best90s') {
      parts.push('(title:("90s" OR "1990s" OR "90s hindi" OR "90s bollywood") OR subject:("1990s" OR bollywood))');
    } else if (cleanTag.toLowerCase() === 'best20s') {
      parts.push('(title:("2000s" OR "2010s" OR "2020s" OR "2000 hindi" OR "new hindi") OR subject:(bollywood OR soundtrack))');
    } else if (cleanTag.toLowerCase() === 'instruments') {
      parts.push('(title:(instrumental OR instruments OR "music only" OR karaoke) OR subject:(instrumental OR instruments))');
    } else if (cleanTag.toLowerCase() === 'popular') {
      parts.push('(title:(popular OR hits OR hit OR chartbuster OR trending) OR subject:(popular OR hits OR bollywood))');
    } else if (cleanTag.toLowerCase() === 'album') {
      parts.push('(title:(album OR soundtrack OR collection OR compilation) OR subject:(album OR soundtrack OR compilation))');
    } else if (cleanTag.toLowerCase() === 'movie') {
      parts.push('(title:(movie OR film OR bollywood OR soundtrack) OR subject:(movie OR film OR bollywood))');
    } else if (cleanTag.toLowerCase() === 'ghazal') {
      parts.push(
        '(title:(ghazal OR "mehdi hassan" OR "ghulam ali" OR "jagjit singh" OR "farida khanum") OR subject:(ghazal))'
      );
    } else if (cleanTag.toLowerCase() === 'evergreen') {
      parts.push(
        '(title:("evergreen" OR "kishore kumar" OR "lata mangeshkar" OR "mohammed rafi" OR "mukesh" OR "asha bhosle" OR "kumar sanu" OR "alka yagnik" OR "old hindi"))'
      );
    } else {
      parts.push(`(title:("${cleanTag}") OR subject:("${cleanTag}"))`);
    }
  } else {
    parts.push(
      '(title:("evergreen" OR "kishore kumar" OR "lata mangeshkar" OR "mohammed rafi" OR "mukesh" OR "kumar sanu" OR "alka yagnik" OR "mehdi hassan" OR "ghulam ali" OR "jagjit singh" OR "old hindi"))'
    );
  }

  return parts.join(' AND ');
}

export interface ArchiveSearchResult {
  tracks: Track[];
  nextPage: number;
  hasMore: boolean;
  pagesScanned: number;
}

export interface ArchiveSearchOptions {
  startPage?: number;
  maxAutoPages?: number;
  targetMinMatches?: number;
  rowsPerPage?: number;
  signal?: AbortSignal;
  onProgress?: (msg: string) => void;
  onPartialTracks?: (tracks: Track[]) => void;
}

async function fetchArchiveSearchPage(
  q: string,
  page: number,
  rowsPerPage: number,
  signal?: AbortSignal
): Promise<{ docs: ArchiveDocMeta[]; rawCount: number; numFound: number }> {
  const params = new URLSearchParams();
  params.set('q', q);
  for (const field of ['identifier', 'title', 'creator', 'subject', 'licenseurl', 'downloads']) {
    params.append('fl[]', field);
  }
  params.append('sort[]', 'downloads desc');
  params.set('rows', String(rowsPerPage));
  params.set('page', String(page));
  params.set('output', 'json');

  const res = await fetchWithTimeout(
    `${ARCHIVE_BASE}/advancedsearch.php?${params.toString()}`,
    10000,
    signal
  );
  if (!res.ok) {
    throw new Error(`Internet Archive HTTP ${res.status}`);
  }

  const json = (await res.json()) as {
    response?: { docs?: Array<Record<string, unknown>>; numFound?: number };
  };
  const rawDocs = Array.isArray(json.response?.docs) ? json.response!.docs! : [];
  const numFound = Number(json.response?.numFound) || 0;

  const docs: ArchiveDocMeta[] = rawDocs
    .map((d): ArchiveDocMeta | null => {
      const identifier = String(d.identifier || '').trim();
      if (!identifier) return null;
      const subjRaw = d.subject;
      const subjects = Array.isArray(subjRaw)
        ? subjRaw.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 6)
        : typeof subjRaw === 'string' && subjRaw.trim()
          ? [subjRaw.trim()]
          : [];
      const licenseUrl = typeof d.licenseurl === 'string' ? d.licenseurl : undefined;
      const downloads = Number(d.downloads) || 0;
      return {
        identifier,
        title: readArchiveString(d.title) || identifier,
        creator: readArchiveString(d.creator) || 'Archival Recording',
        ...(licenseUrl ? { licenseUrl } : {}),
        subjects,
        downloads,
      };
    })
    .filter((d): d is ArchiveDocMeta => d !== null);

  return { docs, rawCount: rawDocs.length, numFound };
}

async function resolveDocWithWorker(
  doc: ArchiveDocMeta,
  effectiveQuery: string,
  hasUserQuery: boolean,
  signal?: AbortSignal
): Promise<Track[]> {
  try {
    if (signal?.aborted) return [];
    const res = await fetchWithTimeout(
      `${ARCHIVE_BASE}/metadata/${encodeURIComponent(doc.identifier)}`,
      8500,
      signal
    );
    if (!res.ok) return [];
    const json = (await res.json()) as {
      metadata?: Record<string, unknown>;
      files?: Array<Record<string, unknown>>;
    };
    const meta = json.metadata || {};
    const files = Array.isArray(json.files) ? json.files : [];
    if (files.length === 0) return [];
    return await matchArchiveFolderInWorker(
      doc,
      meta,
      files,
      effectiveQuery,
      hasUserQuery,
      signal
    );
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    return [];
  }
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  workerFn: (item: T) => Promise<void>,
  signal?: AbortSignal
): Promise<void> {
  if (items.length === 0) return;
  let nextIdx = 0;
  const count = Math.min(concurrency, items.length);
  const runners = Array.from({ length: count }, async () => {
    while (nextIdx < items.length) {
      if (signal?.aborted) return;
      const current = items[nextIdx++];
      await workerFn(current);
    }
  });
  await Promise.all(runners);
}

export async function fetchArchiveFolderTracks(
  identifier: string,
  signal?: AbortSignal
): Promise<{ title: string; artist: string; tracks: Track[] }> {
  const cleanId = identifier.trim();
  const res = await fetchWithTimeout(
    `${ARCHIVE_BASE}/metadata/${encodeURIComponent(cleanId)}`,
    12000,
    signal
  );
  if (!res.ok) throw new Error(`Archive folder HTTP ${res.status}`);
  const json = (await res.json()) as {
    metadata?: Record<string, unknown>;
    files?: Array<Record<string, unknown>>;
  };

  const meta = json.metadata || {};
  const files = Array.isArray(json.files) ? json.files : [];
  return parseFullFolderInWorker(cleanId, meta, files, signal);
}

export async function searchArchiveTracksDeep(
  query: string,
  tag?: string,
  options: ArchiveSearchOptions = {}
): Promise<ArchiveSearchResult> {
  const startPage = Math.max(1, options.startPage ?? 1);
  const hasUserQuery = query.trim().length > 0;
  const maxAutoPages = options.maxAutoPages ?? (hasUserQuery ? 5 : 2);
  const targetMinMatches = options.targetMinMatches ?? (hasUserQuery ? 12 : 8);
  const rowsPerPage = Math.min(Math.max(options.rowsPerPage ?? 18, 1), 24);
  const signal = options.signal;
  const onProgress = options.onProgress;
  const onPartialTracks = options.onPartialTracks;

  const effectiveTag = hasUserQuery ? undefined : tag;
  const q = buildQuery(query, effectiveTag);
  const effectiveQuery =
    query.trim() ||
    (effectiveTag && effectiveTag !== 'All' && effectiveTag !== 'Archive' && effectiveTag !== '320k'
      ? effectiveTag
      : '');

  const threadCount = getSearchThreadCount();
  const parallelPageWave = hasUserQuery ? Math.min(3, maxAutoPages) : Math.min(2, maxAutoPages);
  const folderConcurrency = Math.min(12, Math.max(8, threadCount * 2));

  const out: Track[] = [];
  const seenUrls = new Set<string>();
  const seenFolderIds = new Set<string>();
  let page = startPage;
  let pagesScanned = 0;
  let hasMore = true;

  while (pagesScanned < maxAutoPages && hasMore) {
    if (signal?.aborted) break;
    const remaining = maxAutoPages - pagesScanned;
    const waveSize = Math.min(parallelPageWave, remaining);
    const wavePages = Array.from({ length: waveSize }, (_, i) => page + i);

    if (wavePages.length > 1) {
      onProgress?.(
        `Scanning Archive pages ${wavePages[0]}–${wavePages[wavePages.length - 1]} (${threadCount} threads)...`
      );
    } else if (pagesScanned > 0) {
      onProgress?.(`Deep scanning Archive page ${wavePages[0]} (${threadCount} threads)...`);
    }

    const waveResults = await Promise.allSettled(
      wavePages.map((p) => fetchArchiveSearchPage(q, p, rowsPerPage, signal))
    );

    if (signal?.aborted) break;

    const waveDocs: ArchiveDocMeta[] = [];
    let anyPageSuccess = false;
    let firstError: unknown = null;
    let waveHasMore = true;

    for (let i = 0; i < waveResults.length; i += 1) {
      const r = waveResults[i];
      const pNum = wavePages[i];
      pagesScanned += 1;
      if (r.status === 'fulfilled') {
        anyPageSuccess = true;
        if (r.value.rawCount < rowsPerPage || (r.value.numFound > 0 && pNum * rowsPerPage >= r.value.numFound)) {
          waveHasMore = false;
        }
        for (const doc of r.value.docs) {
          if (seenFolderIds.has(doc.identifier)) continue;
          seenFolderIds.add(doc.identifier);
          waveDocs.push(doc);
        }
      } else if (!firstError) {
        firstError = r.reason;
      }
    }

    if (!anyPageSuccess && pagesScanned === wavePages.length && firstError) {
      throw firstError instanceof Error ? firstError : new Error('Internet Archive search failed');
    }

    page += wavePages.length;
    hasMore = waveHasMore;

    if (waveDocs.length === 0) {
      if (!anyPageSuccess) break;
      if (!hasMore) break;
      continue;
    }

    let completedFolders = 0;
    onProgress?.(
      `Matching ${waveDocs.length} Archive folders across ${threadCount} threads...`
    );

    await runWithConcurrency(
      waveDocs,
      folderConcurrency,
      async (doc) => {
        if (signal?.aborted) return;
        const tracks = await resolveDocWithWorker(doc, effectiveQuery, hasUserQuery, signal);
        completedFolders += 1;

        const fresh: Track[] = [];
        for (const t of tracks) {
          if (seenUrls.has(t.streamUrl)) continue;
          seenUrls.add(t.streamUrl);
          out.push(t);
          fresh.push(t);
        }

        if (fresh.length > 0 && !signal?.aborted) {
          onPartialTracks?.(fresh);
        }
        if (
          completedFolders % 6 === 0 ||
          completedFolders === waveDocs.length
        ) {
          onProgress?.(
            `Scanned ${completedFolders}/${waveDocs.length} folders (${threadCount} threads) · ${out.length} match${out.length === 1 ? '' : 'es'}`
          );
        }
      },
      signal
    );

    if (out.length >= targetMinMatches) break;
  }

  // Relaxed surname/distinctive-word fallback when a multi-word typo (e.g. "ajit jalota" -> "jalota",
  // "attaullah khna" -> "attaullah") yielded very few tracks from the strict AND search.
  if (startPage === 1 && hasUserQuery && out.length < 4 && !signal?.aborted) {
    const cleanQ = normalizeSearchQuery(query);
    const words = cleanQ.split(/\s+/).filter((w) => w.length >= 4);
    const genericWords = new Set(['kumar', 'singh', 'khan', 'shah', 'begum', 'song', 'songs', 'music', 'hindi', 'urdu', 'ghazal']);
    const distinctive = words
      .filter((w) => !genericWords.has(w))
      .sort((a, b) => b.length - a.length);
    const focusWord = distinctive[0];
    if (focusWord && words.length >= 2) {
      const variants = expandQueryVariants(focusWord);
      const fbQuery = `mediatype:(audio) AND -identifier:(gov.uscourts) AND -title:(quran OR interview OR podcast OR lecture OR sermon OR sholawat) AND (${variants
        .map((v) => `"${v}"`)
        .join(' OR ')})`;
      onProgress?.(`Expanding search for "${focusWord}" across ${threadCount} threads...`);
      try {
        const fbPage = await fetchArchiveSearchPage(fbQuery, 1, 20, signal);
        const fbDocs = fbPage.docs.filter((d) => !seenFolderIds.has(d.identifier));
        fbDocs.forEach((d) => seenFolderIds.add(d.identifier));
        if (fbDocs.length > 0 && !signal?.aborted) {
          await runWithConcurrency(
            fbDocs,
            folderConcurrency,
            async (doc) => {
              if (signal?.aborted) return;
              const tracks = await resolveDocWithWorker(doc, effectiveQuery, hasUserQuery, signal);
              const fresh: Track[] = [];
              for (const t of tracks) {
                if (seenUrls.has(t.streamUrl)) continue;
                seenUrls.add(t.streamUrl);
                out.push(t);
                fresh.push(t);
              }
              if (fresh.length > 0 && !signal?.aborted) {
                onPartialTracks?.(fresh);
              }
            },
            signal
          );
        }
      } catch {
        // Ignore relaxed fallback network failure.
      }
    }
  }

  // Some classic ghazals are indexed by singer/album rather than track title.
  // Search those catalogue entries too, but keep matching against the user's exact song query.
  const catalogueFallbacks: Record<string, string[]> = {
    'tham ke baras': ['Alka Yagnik', 'Mere Mehboob'],
    'maine munh ko kafan mein chhupa jab liya': ['Chandan Dass', 'Tamanna'],
  };
  const normalizedSongQuery = normalizeSearchQuery(query).replace(/\bme\b/g, 'mein');
  const catalogueQueries = catalogueFallbacks[normalizedSongQuery];
  if (startPage === 1 && hasUserQuery && catalogueQueries && out.length < 4 && !signal?.aborted) {
    onProgress?.('Checking singer and album catalogues for this song...');
    const fallbackPages = await Promise.allSettled(
      catalogueQueries.map((catalogueQuery) =>
        fetchArchiveSearchPage(buildQuery(catalogueQuery), 1, 20, signal)
      )
    );
    const fallbackDocs: ArchiveDocMeta[] = [];
    for (const result of fallbackPages) {
      if (result.status !== 'fulfilled') continue;
      for (const doc of result.value.docs) {
        if (seenFolderIds.has(doc.identifier)) continue;
        seenFolderIds.add(doc.identifier);
        fallbackDocs.push(doc);
      }
    }
    if (fallbackDocs.length > 0 && !signal?.aborted) {
      await runWithConcurrency(
        fallbackDocs,
        folderConcurrency,
        async (doc) => {
          if (signal?.aborted) return;
          const tracks = await resolveDocWithWorker(doc, effectiveQuery, hasUserQuery, signal);
          const fresh: Track[] = [];
          for (const track of tracks) {
            if (seenUrls.has(track.streamUrl)) continue;
            seenUrls.add(track.streamUrl);
            out.push(track);
            fresh.push(track);
          }
          if (fresh.length > 0 && !signal?.aborted) onPartialTracks?.(fresh);
        },
        signal
      );
    }
  }

  const ranked = signal?.aborted
    ? out
    : await filterAndRankInWorker(out, effectiveQuery, signal);

  return {
    tracks: ranked,
    nextPage: page,
    hasMore,
    pagesScanned,
  };
}

export async function searchArchiveTracks(
  query: string,
  tag?: string,
  rows = 18,
  signal?: AbortSignal
): Promise<Track[]> {
  const res = await searchArchiveTracksDeep(query, tag, {
    startPage: 1,
    maxAutoPages: query.trim() ? 4 : 2,
    rowsPerPage: rows,
    signal,
  });
  return res.tracks;
}
