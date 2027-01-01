export type TrackSource = 'audius' | 'archive' | 'jamendo';

export type AudioQuality = 'flac' | 'kbps320' | 'kbps128' | 'unknown';

export type SourceFilter = 'all' | 'audius' | 'archive';

export interface Track {
  id: string;
  title: string;
  artist: string;
  source: TrackSource;
  streamUrl: string;
  fallbackStreamUrl?: string;
  artworkUrl?: string;
  durationSeconds: number;
  quality: AudioQuality;
  bitrateKbps: number;
  formatLabel: string;
  tags: string[];
  license?: string;
  playCount?: number;
  favoriteCount?: number;
  downloads?: number;
  isMp3?: boolean;
  archiveIdentifier?: string;
  archiveFileCount?: number;
  addedAtMs?: number;
  cachedSizeBytes?: number;
}

export interface Playlist {
  id: string;
  name: string;
  createdAtMs: number;
  tracks: Track[];
}

export const DISCOVERY_TAGS = [
  'All',
  'Hindi',
  'Urdu',
  'Album',
  'Movie',
  'Gazal',
  'Qawwali',
  'Sufi',
  'popular',
  'hits everygreen',
  'best90s',
  'best20s',
  'instruments',
  'Sabbir Kumar',
  'Kishore Kumar',
  'Altaf Raza',
  'Agam Kumar Nigam',
  'Sonu Nigam',
  'Himesh Reshammiya',
  'Kumar Sanu',
  'Udit Narayan',
  'Mohammed Rafi',
  'Mukesh',
  'Babul Supriyo',
  'Abhijeet Bhattacharya',
  'Mika Singh',
  'Mohit Chauhan',
  'Shaan',
  'Lucky Ali',
] as const;

export type DiscoveryTag = (typeof DISCOVERY_TAGS)[number];

export function qualityRank(q: AudioQuality): number {
  switch (q) {
    case 'kbps320':
      return 3;
    case 'kbps128':
      return 2;
    case 'flac':
      return 1;
    default:
      return 0;
  }
}

export function qualityBadge(q: AudioQuality, bitrateKbps?: number): string {
  if (q === 'kbps320') {
    if (bitrateKbps && bitrateKbps >= 256 && bitrateKbps < 300) return `${bitrateKbps}k`;
    return '320k';
  }
  if (q === 'kbps128') {
    if (bitrateKbps && bitrateKbps >= 160 && bitrateKbps < 256) return `${bitrateKbps}k`;
    return '128k';
  }
  if (q === 'flac') return 'FLAC';
  return 'MP3';
}

export function sourceLabel(source: TrackSource): string {
  switch (source) {
    case 'audius':
      return 'Audius';
    case 'archive':
      return 'Internet Archive';
    case 'jamendo':
      return 'Jamendo CC';
  }
}

// Strictly spelling/typo fixes only — NEVER replace valid artist names with genre words.
const TYPO_MAP: Record<string, string> = {
  gazal: 'ghazal',
  gazals: 'ghazal',
  gajal: 'ghazal',
  ghazals: 'ghazal',
  ghazl: 'ghazal',
  qawali: 'qawwali',
  qawalli: 'qawwali',
  kawali: 'qawwali',
  qawwalis: 'qawwali',
  sufiyana: 'sufi',
  sufiana: 'sufi',
  punjbi: 'punjabi',
  bolywood: 'bollywood',
  bollywod: 'bollywood',
  pakisani: 'pakistani',
  pakstani: 'pakistani',
  khna: 'khan',
  kahn: 'khan',
  ataulah: 'ataullah',
  attaulah: 'attaullah',
  ataulla: 'ataullah',
  attaulla: 'attaullah',
  jalotta: 'jalota',
  chndn: 'chandan',
  gulam: 'ghulam',
  jagjeet: 'jagjit',
  nushrat: 'nusrat',
  arjit: 'arijit',
  arijeet: 'arijit',
  kishor: 'kishore',
  kisor: 'kishore',
  rafee: 'rafi',
  mehmood: 'mahmood',
  nigham: 'nigam',
  goshal: 'ghoshal',
  khanam: 'khanum',
  udas: 'udhas',
};

const QUERY_VARIANTS: Record<string, string[]> = {
  das: ['das', 'dass'],
  dass: ['das', 'dass'],
  anup: ['anup', 'anoop'],
  anoop: ['anup', 'anoop'],
  ataullah: ['ataullah', 'attaullah'],
  attaullah: ['ataullah', 'attaullah'],
  hassan: ['hassan', 'hasan'],
  hasan: ['hassan', 'hasan'],
  khanum: ['khanum', 'khanam'],
  khanam: ['khanum', 'khanam'],
  mohammed: ['mohammed', 'mohammad', 'mohd'],
  mohammad: ['mohammed', 'mohammad', 'mohd'],
  mohd: ['mohammed', 'mohammad', 'mohd'],
  jagjit: ['jagjit', 'jagjeet'],
  kishore: ['kishore', 'kishor'],
  udhas: ['udhas', 'udas'],
  mahmood: ['mahmood', 'mehmood'],
  ghulam: ['ghulam', 'gulam'],
  qawwali: ['qawwali', 'qawali'],
  ye: ['ye', 'yeh'],
  yeh: ['ye', 'yeh'],
  vaada: ['vaada', 'vada', 'wada'],
  vada: ['vaada', 'vada', 'wada'],
  wada: ['vaada', 'vada', 'wada'],
};

export function expandQueryVariants(word: string): string[] {
  const clean = (TYPO_MAP[word.toLowerCase()] ?? word.toLowerCase()).trim();
  if (!clean) return [];
  return QUERY_VARIANTS[clean] ?? [clean];
}

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'song',
  'songs',
  'music',
  'mp3',
  'audio',
  'full',
  'new',
  'all',
  'best',
  'movie',
  'movies',
  'download',
]);

export function cleanTrackTitle(raw: string): string {
  let text = raw;
  try {
    if (/%[0-9A-Fa-f]{2}/.test(text)) text = decodeURIComponent(text);
  } catch {
    // Keep original if malformed URI sequence.
  }
  return text
    .replace(/\(?\s*MP3[_\s-]*\d+\s*K(?:bps)?\s*\)?/gi, '')
    .replace(/\(\s*\d{2,3}\s*k\s*\)/gi, '')
    .replace(/\(\s*\d{3,4}p\s*\)/gi, '')
    .replace(/_{2,}/g, ' ')
    .replace(/_/g, ' ')
    .replace(/\s*\|\s*/g, ' · ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function normalizeSearchQuery(raw: string): string {
  const tokens = raw
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);

  return tokens.map((tok) => TYPO_MAP[tok] ?? tok).join(' ');
}

export function expandSearchTerms(raw: string): string[] {
  const normalized = normalizeSearchQuery(raw);
  const tokens = normalized
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
  if (tokens.length > 0) return [...new Set(tokens)];
  return normalized.split(/\s+/).filter((t) => t.length >= 2);
}

export function compactAlphaNum(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9\u0600-\u06FF\u0900-\u097F]+/g, '');
}

/**
 * Light Roman-Hindi/Urdu phonetic folding so common spelling variants match:
 * e.g. jaane/jane, pyaar/pyar, naa/na, mein/main, dil/dila, tumhein/tumhe.
 */
export function foldRomanHindi(word: string): string {
  return word
    .toLowerCase()
    .replace(/aa+/g, 'a')
    .replace(/ee+/g, 'i')
    .replace(/oo+/g, 'u')
    .replace(/ei/g, 'i')
    .replace(/ai/g, 'e')
    .replace(/au/g, 'o')
    .replace(/ph/g, 'f')
    .replace(/kh/g, 'k')
    .replace(/gh/g, 'g')
    .replace(/bh/g, 'b')
    .replace(/dh/g, 'd')
    .replace(/th/g, 't')
    .replace(/sh/g, 's')
    .replace(/chh/g, 'c')
    .replace(/ch/g, 'c')
    .replace(/([a-z])\1+/g, '$1')
    .replace(/e$/g, '')
    .replace(/n$/g, '');
}

/**
 * Builds a safe, non-nested fuzzy regex for Roman-Hindi / Urdu spelling variants:
 * handles v/w, z/j, q/k, f/ph, s/sh, double letters, and vowel stretches (a/aa, e/ee/i, o/oo/u).
 */
export function buildFuzzyWordRegex(rawWord: string): RegExp | null {
  const w = rawWord.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20);
  if (w.length < 3) return null;

  let pattern = '';
  let i = 0;
  while (i < w.length) {
    const ch = w[i];
    const two = w.slice(i, i + 2);
    if (two === 'ph') {
      pattern += '(?:ph|f)';
      i += 2;
    } else if (two === 'ch') {
      pattern += 'ch+';
      i += 2;
    } else if (two === 'sh') {
      pattern += 'sh?';
      i += 2;
    } else if (two === 'kh' || two === 'gh' || two === 'bh' || two === 'dh' || two === 'th') {
      pattern += `${ch}h?`;
      i += 2;
    } else if (ch === 'a' || ch === 'e' || ch === 'i' || ch === 'o' || ch === 'u' || ch === 'y') {
      // Collapse consecutive vowels into a single bounded vowel group (no nested quantifiers).
      while (i < w.length && 'aeiouy'.includes(w[i])) i += 1;
      pattern += ch === 'a' ? '[ae]{1,2}' : ch === 'o' || ch === 'u' ? '[ou]{1,2}' : '[eiy]{1,2}';
    } else if (ch === 'v' || ch === 'w') {
      pattern += '[vw]';
      i += 1;
    } else if (ch === 'z' || ch === 'j') {
      pattern += '[zj]';
      i += 1;
    } else if (ch === 'q' || ch === 'k') {
      pattern += '[qk]';
      i += 1;
    } else if (ch === 'f') {
      pattern += '(?:f|ph)';
      i += 1;
    } else if (ch === 's') {
      while (i < w.length && w[i] === 's') i += 1;
      pattern += 's{1,2}h?';
    } else {
      // Allow optional h after aspirated stops (b,d,g,k,t,c) or single repeated consonant.
      const prev = w[i - 1];
      if (ch !== prev) pattern += 'bdgkpt'.includes(ch) ? `${ch}h?` : `${ch}{1,2}`;
      i += 1;
    }
  }

  // Strictly anchored to word boundaries so "ghazal" never matches "gaza" and "hindi" never matches "hindia".
  return new RegExp(`(^|[^a-z0-9])${pattern}($|[^a-z0-9])`, 'i');
}

function boundedEditDistance(a: string, b: string, maxDist: number): number {
  if (Math.abs(a.length - b.length) > maxDist) return maxDist + 1;
  const dp = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) dp[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    let prev = dp[0];
    dp[0] = i;
    let rowMin = dp[0];
    for (let j = 1; j <= b.length; j += 1) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
      if (dp[j] < rowMin) rowMin = dp[j];
    }
    if (rowMin > maxDist) return maxDist + 1;
  }
  return dp[b.length];
}

const STRICT_WORD_ONLY = new Set(['hindi', 'urdu', 'ghazal', 'sufi', 'gaza', 'punjab', 'punjabi']);

export function matchesFuzzyTerm(haystack: string, word: string): boolean {
  const normalizedHaystack = normalizeSearchQuery(haystack);
  const normalizedWord = normalizeSearchQuery(word);
  const compactHaystack = compactAlphaNum(normalizedHaystack);
  const compactWord = compactAlphaNum(normalizedWord);
  // Everything-style substring matching: a query fragment may occur at the
  // beginning, middle, or end of a title/artist/album/folder word.
  if (normalizedWord.length >= 3 && normalizedHaystack.includes(normalizedWord)) return true;
  if (compactWord.length >= 3 && compactHaystack.includes(compactWord)) return true;
  if (containsWholeWord(haystack, word)) return true;
  // Match common Roman-Hindi spellings such as "ye" / "yeh" and "vaada" / "wada".
  if (expandQueryVariants(word).some((variant) => variant !== word && containsWholeWord(haystack, variant))) {
    return true;
  }
  if (word.length < 3 || /[^\x00-\x7F]/.test(word)) return false;

  // 1. Safe Roman-Hindi / Urdu regex check (handles v/w, z/j, q/k, f/ph, vowel stretches)
  const fuzzyRe = buildFuzzyWordRegex(word);
  if (fuzzyRe && fuzzyRe.test(haystack)) return true;

  // 2. Phonetic folding check
  const targetFold = foldRomanHindi(word);
  const hayWords = haystack
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);
  if (targetFold.length >= 3 && hayWords.some((hw) => foldRomanHindi(hw) === targetFold)) {
    return true;
  }

  // 3. Guarded adjacent transposition check for 4+ letter typos (e.g. "khna" -> "khan", "raif" -> "rafi").
  const lowerWord = word.toLowerCase();
  if (!STRICT_WORD_ONLY.has(lowerWord) && lowerWord.length >= 4) {
    const firstChar = lowerWord[0];
    const hasTransposition = hayWords.some((hw) => {
      if (hw.length !== lowerWord.length || hw[0] !== firstChar) return false;
      const diffs: number[] = [];
      for (let i = 0; i < hw.length; i += 1) {
        if (hw[i] !== lowerWord[i]) diffs.push(i);
        if (diffs.length > 2) return false;
      }
      return (
        diffs.length === 2 &&
        diffs[1] === diffs[0] + 1 &&
        hw[diffs[0]] === lowerWord[diffs[1]] &&
        hw[diffs[1]] === lowerWord[diffs[0]]
      );
    });
    if (hasTransposition) return true;
  }

  // 4. Guarded typo distance for longer words (same starting letter, never on strict genre tags like "hindi").
  if (!STRICT_WORD_ONLY.has(lowerWord) && lowerWord.length >= 5) {
    const maxDist = lowerWord.length >= 8 ? 2 : 1;
    const firstChar = lowerWord[0];
    return hayWords.some(
      (hw) =>
        hw[0] === firstChar &&
        hw.length >= 4 &&
        boundedEditDistance(lowerWord, hw, maxDist) <= maxDist
    );
  }
  return false;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsWholeWord(haystack: string, word: string): boolean {
  if (!word) return false;
  if (/[^\x00-\x7F]/.test(word)) {
    return haystack.includes(word);
  }
  const re = new RegExp(`(^|[^a-z0-9])${escapeRegex(word)}($|[^a-z0-9])`, 'i');
  return re.test(haystack);
}

function matchesTermSmart(haystack: string, word: string): boolean {
  return matchesFuzzyTerm(haystack, word);
}

const NOISE_PATTERN =
  /\b(quran|surah|reciter|hadith|tafseer|bayans?|sermon|interview|podcast|uscourts|peace plan|flotzilla|trump|bensound|sholawat)\b/i;

export function isRelevantMusicTrack(track: Track, rawQuery: string): boolean {
  const cleanQ = normalizeSearchQuery(rawQuery);
  const title = cleanTrackTitle(track.title).toLowerCase();
  const artist = track.artist.toLowerCase();
  const tags = track.tags.join(' ').toLowerCase();
  const haystack = `${title} ${artist} ${tags}`;

  // Reject non-music noise unless the user explicitly searched for it.
  if (NOISE_PATTERN.test(haystack) && !NOISE_PATTERN.test(cleanQ)) {
    return false;
  }

  // Reject obvious non-music short clips.
  if (track.durationSeconds > 0 && track.durationSeconds < 25) return false;

  if (!cleanQ) return true;

  // Special handling for Pakistani Ghazal queries so real Pakistani masters match even if "pakistani" isn't in the title.
  if (cleanQ === 'pakistani ghazal' || cleanQ === 'urdu ghazal') {
    return (
      containsWholeWord(haystack, 'ghazal') ||
      containsWholeWord(haystack, 'ghazals') ||
      /(mehdi hassan|ghulam ali|farida khanum|iqbal bano|abida parveen|ahmed rushdi|noor jehan|ataullah|munni begum|habib wali|pakistan)/i.test(
        haystack
      )
    );
  }

  // Evergreen Bollywood radio matching across classic golden-era and 90s legends.
  if (cleanQ === 'evergreen' || cleanQ === 'evergreen bollywood' || cleanQ === 'evergreen songs') {
    return /(evergreen|kishore\s*kumar|lata\s*mangeshkar|moh(?:ammed|d\.?|ammad)\s*rafi|mukesh|asha\s*bhosle|r\.?\s*d\.?\s*burman|s\.?\s*d\.?\s*burman|hemant\s*kumar|manna\s*dey|talat\s*mahmood|jagjit\s*singh|kumar\s*sanu|udit\s*narayan|alka\s*yagnik|sonu\s*nigam|anuradha\s*paudwal|kavita\s*krishnamurthy|abhijeet|old\s*hindi|retro\s*bollywood|golden\s*era|classic\s*bollywood|bollywood\s*(?:60s|70s|80s|90s)|(?:60s|70s|80s|90s)\s*hindi|classic\s*hindi|purane\s*gane|sadabahar)/i.test(
      haystack
    );
  }

  // Match each meaningful word anywhere in title, artist, album, or source tags.
  // This supports words in any order and fragments from the middle/end of a word.
  const allFields = normalizeSearchQuery(`${title} ${artist} ${tags}`);
  const allCompactFields = compactAlphaNum(allFields);
  const anywhereTerms = expandSearchTerms(cleanQ).filter((term) => term.length >= 3);
  if (anywhereTerms.length > 0 && anywhereTerms.every((term) => {
    const compactTerm = compactAlphaNum(term);
    return allFields.includes(term) || (compactTerm.length >= 3 && allCompactFields.includes(compactTerm));
  })) score += 75 + anywhereTerms.length * 24;

  // Exact or spaceless full phrase match catches titles like "TumHiHo" / "LagJaGale" / "ChupkeChupke".
  const compactQ = compactAlphaNum(cleanQ);
  const compactHay = compactAlphaNum(`${title} ${artist}`);
  if (compactQ.length >= 5 && compactHay.includes(compactQ)) {
    return true;
  }

  const terms = expandSearchTerms(cleanQ);
  if (terms.length === 0) return true;

  // Single-word query: allow safe fuzzy regex for artist/song typos (e.g. "arjit" -> "arijit", "ghajal" -> "ghazal")
  // while keeping strict word boundaries so "ghazal" never matches "gaza", "hindi" never matches "hindia", and "kabira" never matches "karina".
  if (terms.length === 1) {
    const term = terms[0];
    return (
      matchesFuzzyTerm(title, term) ||
      matchesFuzzyTerm(artist, term) ||
      matchesFuzzyTerm(tags, term)
    );
  }

  // Multi-word song-title lookup: a title can be indexed with extra soundtrack,
  // film, singer or version text around it. Accept a strong title-only token match
  // before evaluating artist/tags, but require at least 3 query words to avoid
  // turning a generic two-word search into unrelated results.
  if (terms.length >= 3) {
    const titleHits = terms.filter((term) => matchesTermSmart(title, term));
    const distinctiveTitleHit = terms.some(
      (term) => term.length >= 4 && !STRICT_WORD_ONLY.has(term) && matchesTermSmart(title, term)
    );
    if (distinctiveTitleHit && titleHits.length >= Math.ceil(terms.length * 0.5)) return true;
  }

  // Multi-word query: require every useful term, but allow each term to match
  // as a substring anywhere across title, artist, album, or source metadata.
  const compactAll = compactAlphaNum(haystack);
  const anywhereHits = terms.filter((term) => {
    const compactTerm = compactAlphaNum(term);
    return term.length >= 3 && (haystack.includes(term) || (compactTerm.length >= 3 && compactAll.includes(compactTerm)));
  });
  if (anywhereHits.length === terms.length) return true;

  // Multi-word song/artist query: exact phrase OR enough smart/regex/phonetic word matches.
  if (haystack.includes(cleanQ)) return true;
  let hits = 0;
  let distinctiveExactHit = false;
  const genericWords = new Set(['kumar', 'singh', 'khan', 'ali', 'shah', 'begum', 'bai', 'ji', 'sahab', 'saheb', 'devi', 'das', 'dass', 'sharma', 'verma', 'mishra', 'kapoor']);
  for (const term of terms) {
    if (matchesTermSmart(haystack, term)) {
      hits += 1;
      if (term.length >= 5 && !genericWords.has(term) && !STRICT_WORD_ONLY.has(term)) {
        // Also verify whole/variant match on title or artist so "ajit jalota" matches "Anup Jalota"
        // and "attaullah khna" matches "Attaullah Khan".
        const variants = expandQueryVariants(term);
        if (variants.some((v) => containsWholeWord(`${title} ${artist} ${tags}`, v) || matchesFuzzyTerm(`${title} ${artist}`, v))) {
          distinctiveExactHit = true;
        }
      }
    }
  }
  const required = Math.min(terms.length, Math.max(2, Math.ceil(terms.length * 0.55)));
  if (hits >= required) return true;
  if (terms.length === 2 && distinctiveExactHit && hits >= 1) return true;
  return false;
}

export function sortTracksByQuality(tracks: Track[]): Track[] {
  return [...tracks].sort((a, b) => {
    const mp3Diff = Number(b.isMp3 !== false) - Number(a.isMp3 !== false);
    if (mp3Diff !== 0) return mp3Diff;
    const rankDiff = qualityRank(b.quality) - qualityRank(a.quality);
    if (rankDiff !== 0) return rankDiff;
    const brDiff = b.bitrateKbps - a.bitrateKbps;
    if (brDiff !== 0) return brDiff;
    const popA = (a.playCount || 0) + (a.downloads || 0) + (a.favoriteCount || 0) * 5;
    const popB = (b.playCount || 0) + (b.downloads || 0) + (b.favoriteCount || 0) * 5;
    if (popB !== popA) return popB - popA;
    return a.title.toLowerCase().localeCompare(b.title.toLowerCase());
  });
}

const NON_ORIGINAL_VERSION_RE =
  /(?:^|[\s([{])(?:feat(?:uring)?\.?|ft\.?|remix(?:ed)?|re-?mix|mashup|mash-up|cover(?: version)?|karaoke|tribute|instrumental version|lofi(?: version)?|slowed(?: \+ reverb)?|sped ?up|nightcore|dj mix|club mix|dance mix|extended mix|live version|unplugged)(?=$|[\s)\]}:|,-])/i;

export function isNonOriginalVersion(track: Track): boolean {
  return NON_ORIGINAL_VERSION_RE.test(cleanTrackTitle(track.title));
}

function trackRelevanceScore(track: Track, query: string): number {
  const title = cleanTrackTitle(track.title).toLowerCase();
  const artist = track.artist.toLowerCase();
  const tags = track.tags.join(' ').toLowerCase();
  const haystack = `${title} ${artist} ${tags}`;

  let score = 0;

  // Prefer original recordings unless the user explicitly searches for an alternate version.
  const explicitlyRequestedAlternate = /\b(feat(?:uring)?|ft|remix|cover|karaoke|mashup|live|unplugged|instrumental|slowed|sped ?up|nightcore)\b/i.test(query);
  if (isNonOriginalVersion(track) && !explicitlyRequestedAlternate) score -= 150;

  // MP3 smoothness & bitrate bonus (prefer smooth MP3 up to 320kbps)
  if (track.isMp3 !== false && track.quality !== 'flac') score += 32;
  if (track.bitrateKbps >= 300) score += 20;
  else if (track.bitrateKbps >= 256) score += 16;
  else if (track.bitrateKbps >= 192) score += 12;
  else if (track.bitrateKbps >= 128) score += 8;

  // Popularity signal (log-scaled)
  const pop = (track.playCount || 0) + (track.downloads || 0) + (track.favoriteCount || 0) * 6;
  if (pop > 0) score += Math.min(24, Math.log10(pop + 1) * 5.8);

  if (track.durationSeconds >= 90 && track.durationSeconds <= 1200) score += 8;

  const cleanQ = normalizeSearchQuery(query);
  if (!cleanQ) {
    if (
      /(evergreen|kishore|lata|rafi|mukesh|asha bhosle|kumar sanu|udit narayan|alka yagnik|old hindi|sadabahar|ghazal|mehdi hassan|ghulam ali|farida khanum|jagjit|bollywood|qawwali|sufi)/i.test(
        haystack
      )
    ) {
      score += 20;
    }
    return score;
  }

  if (cleanQ === 'evergreen' || cleanQ === 'evergreen bollywood' || cleanQ === 'evergreen songs') {
    if (/(kishore|lata|rafi|mukesh|asha bhosle|burman|kumar sanu|udit narayan|alka yagnik)/i.test(haystack)) {
      score += 55;
    }
    if (/(evergreen|sadabahar|golden era|retro|old hindi|classic bollywood|90s|80s|70s|60s)/i.test(haystack)) {
      score += 35;
    }
  }

  const compactQ = compactAlphaNum(cleanQ);
  const compactTitle = compactAlphaNum(title);
  const terms = expandSearchTerms(cleanQ);
  if (title === cleanQ) score += 180;
  else if (title.startsWith(cleanQ)) score += 120;
  else if (title.includes(cleanQ)) score += 95;
  else if (compactQ.length >= 5 && compactTitle.includes(compactQ)) score += 85;
  else if (artist.includes(cleanQ)) score += 65;

  let matchedCount = 0;
  for (const term of terms) {
    if (containsWholeWord(title, term)) {
      score += 40;
      matchedCount += 1;
    } else if (matchesTermSmart(title, term)) {
      score += 28;
      matchedCount += 1;
    } else if (containsWholeWord(artist, term)) {
      score += 26;
      matchedCount += 1;
    } else if (matchesTermSmart(tags, term)) {
      score += 10;
      matchedCount += 1;
    }
  }

  if (terms.length > 1 && matchedCount >= terms.length) score += 45;
  return score;
}

export function rankTracksForSearch(tracks: Track[], query: string): Track[] {
  return [...tracks].sort((a, b) => {
    const scoreDiff = trackRelevanceScore(b, query) - trackRelevanceScore(a, query);
    if (Math.abs(scoreDiff) > 0.01) return scoreDiff;
    return b.bitrateKbps - a.bitrateKbps;
  });
}

const RTL_PATTERN = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

export function containsRtlText(text: string): boolean {
  return RTL_PATTERN.test(text);
}

export function formatDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return '--:--';
  const secs = Math.floor(totalSeconds);
  const hours = Math.floor(secs / 3600);
  const minutes = Math.floor((secs % 3600) / 60);
  const rem = secs % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(rem).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
