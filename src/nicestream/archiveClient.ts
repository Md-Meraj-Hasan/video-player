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

  const artistTag = !cleanQ ? ["sabbir kumar","kishore kumar","altaf raza","agam kumar nigam","sonu nigam","himesh reshammiya","kumar sanu","udit narayan","mohammed rafi","mukesh","babul supriyo","abhijeet bhattacharya","mika singh","mohit chauhan","shaan","lucky ali","attaullah khan","younus algohar","younus al gohar","yunus al gohar"].find((name) => name === effectiveLower) : undefined;
  if (artistTag) {
    const artistPhrase = artistTag.replace(/\s+/g, ' ');
    if (artistTag === 'attaullah khan') {
      parts.push('(title:("attaullah khan" OR "ataullah khan" OR "attaullah khan esakhelvi" OR "attaullah khan niazi") OR creator:("attaullah khan" OR "ataullah khan" OR "attaullah khan esakhelvi" OR "attaullah khan niazi") OR subject:("attaullah khan" OR "ataullah khan"))');
    } else if (artistTag.startsWith('younus') || artistTag.startsWith('yunus')) {
      parts.push('(title:("younus algohar" OR "younus al gohar" OR "yunus al gohar" OR "younus gohar") OR creator:("younus algohar" OR "younus al gohar" OR "yunus al gohar" OR "younus gohar") OR subject:("younus algohar" OR "younus al gohar" OR "yunus al gohar" OR "younus gohar"))');
    } else {
      parts.push(`(title:("${artistPhrase}") OR creator:("${artistPhrase}") OR subject:("${artistPhrase}"))`);
    }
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
  additionalQueries?: string[];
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

export async function searchArchiveCollectionFolders(
  query: string,
  category: 'Movie' | 'Album',
  signal?: AbortSignal
): Promise<ArchiveDocMeta[]> {
  const cleanQuery = normalizeSearchQuery(query);
  if (!cleanQuery) return [];
  const categoryTerms = category === 'Movie'
    ? '(title:(movie OR film OR soundtrack OR cinema OR bollywood OR tollywood OR kollywood) OR subject:(movie OR film OR soundtrack OR cinema))'
    : '(title:(album OR collection OR compilation OR discography OR soundtrack) OR subject:(album OR collection OR compilation OR soundtrack))';
  const queryTerms = `(${buildQuery(cleanQuery)})`;
  const q = `mediatype:(audio) AND ${categoryTerms} AND ${queryTerms}`;
  const pages = await Promise.all([
    fetchArchiveSearchPage(q, 1, 30, signal),
    fetchArchiveSearchPage(q, 2, 30, signal),
  ]);
  const seen = new Set<string>();
  return pages.flatMap((page) => page.docs).filter((doc) => {
    if (seen.has(doc.identifier)) return false;
    seen.add(doc.identifier);
    const metadata = normalizeSearchQuery([doc.title, doc.creator, ...doc.subjects].join(' '));
    return cleanQuery.split(/\s+/).filter(Boolean).every((term) => metadata.includes(term));
  }).slice(0, 40);
}

async function resolveDocWithWorker(
  doc: ArchiveDocMeta,
  effectiveQuery: string,
  hasUserQuery: boolean,
  signal?: AbortSignal
): Promise<Track[]> {
  // Keep a deadline around the complete metadata download + JSON parse + worker
  // matching. fetchWithTimeout alone only covers response headers; a stalled
  // response body could otherwise leave one of the folder workers waiting forever.
  const maxAttempts = 2;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const attemptController = new AbortController();
    const timeout = window.setTimeout(() => attemptController.abort(), 15000);
    const onExternalAbort = () => attemptController.abort();
    signal?.addEventListener('abort', onExternalAbort, { once: true });
    try {
      const res = await fetchWithTimeout(
        `${ARCHIVE_BASE}/metadata/${encodeURIComponent(doc.identifier)}`,
        10000,
        attemptController.signal
      );
      if (!res.ok) {
        if ((res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
          continue;
        }
        return [];
      }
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
        attemptController.signal
      );
    } catch (err) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      // Retry a timed-out/network-failed folder once, then continue to the next.
      if (attempt === maxAttempts) return [];
    } finally {
      window.clearTimeout(timeout);
      signal?.removeEventListener('abort', onExternalAbort);
    }
  }
  return [];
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
  const categoryAliases = !hasUserQuery ? (CATEGORY_SEARCH_ALIASES[(tag || '').trim().toLowerCase()] || []) : [];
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

  // Generic recovery pass: when the strict full-query search is sparse, search
  // the strongest words independently. This works for any song/artist/album and
  // avoids maintaining a hand-written catalogue of individual tracks.
  if (startPage === 1 && hasUserQuery && out.length < 8 && !signal?.aborted) {
    const words = normalizeSearchQuery(query)
      .split(/\s+/)
      .filter((word) => word.length >= 4);
    const genericWords = new Set([
      'kumar', 'singh', 'khan', 'shah', 'begum', 'song', 'songs', 'music',
      'hindi', 'urdu', 'ghazal', 'album', 'movie', 'mp3', 'audio',
    ]);
    const focusWords = [...new Set(words.filter((word) => !genericWords.has(word)))]
      .sort((a, b) => b.length - a.length)
      .slice(0, 4);
    if (focusWords.length > 0) {
      onProgress?.(`Expanding search using ${focusWords.length} distinctive query terms...`);
      const fallbackPages = await Promise.allSettled(
        focusWords.map((word) => fetchArchiveSearchPage(buildQuery(word), 1, 20, signal))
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
  }

  // Search alternate names used by public catalogues under the selected NiceStream category.
  if (startPage === 1 && !hasUserQuery && categoryAliases.length > 0 && !signal?.aborted) {
    onProgress?.(`Searching alternate ${tag} catalogue labels in Internet Archive...`);
    const aliasPages = await Promise.allSettled(
      categoryAliases.slice(0, 8).map((alias) => fetchArchiveSearchPage(buildQuery(alias), 1, 18, signal))
    );
    const aliasDocs: ArchiveDocMeta[] = [];
    for (const result of aliasPages) {
      if (result.status !== 'fulfilled') continue;
      for (const doc of result.value.docs) {
        if (seenFolderIds.has(doc.identifier)) continue;
        seenFolderIds.add(doc.identifier);
        aliasDocs.push(doc);
      }
    }
    await runWithConcurrency(aliasDocs, folderConcurrency, async (doc) => {
      if (signal?.aborted) return;
      const found = await resolveDocWithWorker(doc, '', false, signal);
      const fresh = found.filter((track) => !seenUrls.has(track.streamUrl));
      for (const track of fresh) { seenUrls.add(track.streamUrl); out.push(track); }
      if (fresh.length && !signal?.aborted) onPartialTracks?.(fresh);
    }, signal);
  }

  // Search AI-discovered aliases and metadata variants as independent Archive
  // queries. This is a true remote retrieval pass, not only local fuzzy ranking.
  if (startPage === 1 && hasUserQuery && options.additionalQueries?.length && !signal?.aborted) {
    const variants = [...new Set(options.additionalQueries
      .map((value) => value.trim())
      .filter((value) => value.length >= 3 && normalizeSearchQuery(value) !== normalizeSearchQuery(query)))]
      .slice(0, 6);
    if (variants.length) {
      onProgress?.(`Deep searching ${variants.length} AI title/artist/album variants in Internet Archive...`);
      const variantPages = await Promise.allSettled(
        variants.map((variant) => fetchArchiveSearchPage(buildQuery(variant), 1, 20, signal))
      );
      const variantDocs: ArchiveDocMeta[] = [];
      for (const result of variantPages) {
        if (result.status !== 'fulfilled') continue;
        for (const doc of result.value.docs) {
          if (seenFolderIds.has(doc.identifier)) continue;
          seenFolderIds.add(doc.identifier);
          variantDocs.push(doc);
        }
      }
      await runWithConcurrency(variantDocs, folderConcurrency, async (doc) => {
        if (signal?.aborted) return;
        const found = await resolveDocWithWorker(doc, '', false, signal);
        const fresh = found.filter((track) => !seenUrls.has(track.streamUrl));
        for (const track of fresh) {
          seenUrls.add(track.streamUrl);
          out.push(track);
        }
        if (fresh.length && !signal?.aborted) onPartialTracks?.(fresh);
      }, signal);
    }
  }

  const ranked = signal?.aborted
    ? out
    : await filterAndRankInWorker(out, '', signal);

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
