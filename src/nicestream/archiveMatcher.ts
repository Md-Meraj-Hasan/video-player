import {
  AudioQuality,
  cleanTrackTitle,
  compactAlphaNum,
  foldRomanHindi,
  isRelevantMusicTrack,
  matchesFuzzyTerm,
  normalizeSearchQuery,
  Track,
} from './types';

export const ARCHIVE_BASE = 'https://archive.org';

export interface ArchiveDocMeta {
  identifier: string;
  title: string;
  creator: string;
  licenseUrl?: string;
  subjects: string[];
  downloads: number;
}

interface ArchiveCandidate {
  name: string;
  title: string;
  url: string;
  quality: AudioQuality;
  bitrateKbps: number;
  formatLabel: string;
  durationSeconds: number;
  isMp3: boolean;
}

const COMPILATION_RE =
  /best of|collection|jukebox|evergreen|vintagesense|songs\.pk|flvto|download_|playlist|top \d+|radio ceylon|jaimala/i;

export function parseArchiveDuration(raw: unknown): number {
  if (raw === null || raw === undefined) return 0;
  const text = String(raw).trim();
  if (!text) return 0;
  const numeric = Number(text);
  if (Number.isFinite(numeric) && numeric >= 0) return Math.round(numeric);
  const parts = text.split(':').map((x) => Number.parseInt(x.trim(), 10) || 0);
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

export function parseArchiveBitrate(rawBitrate: unknown, format: string, name: string): number {
  const direct = Number.parseInt(String(rawBitrate || ''), 10);
  if (Number.isFinite(direct) && direct > 0) return Math.min(direct, 320);
  const txt = `${format} ${name}`.toLowerCase();
  if (txt.includes('320')) return 320;
  if (txt.includes('256')) return 256;
  if (txt.includes('192') || txt.includes('vbr')) return 192;
  if (txt.includes('128')) return 128;
  if (txt.includes('64')) return 64;
  return 128;
}

export function resolveMp3Quality(bitrate: number): AudioQuality {
  if (bitrate >= 256) return 'kbps320';
  return 'kbps128';
}

export function readArchiveString(value: unknown): string {
  if (Array.isArray(value)) {
    return value
      .map((x) => String(x || '').trim())
      .filter(Boolean)
      .join(', ');
  }
  return String(value || '').trim();
}

export function cleanArchiveFileLabel(filename: string): string {
  const base = filename.split('/').pop() || filename;
  return cleanTrackTitle(
    base
      .replace(/\.mp3$/i, '')
      .replace(/^\d{1,4}[\s._-]+/, '')
      .replace(/-/g, ' ')
      .replace(/\s*\([^)]*songspk[^)]*\)/gi, '')
      .replace(/\s*\([^)]*pagalworld[^)]*\)/gi, '')
  );
}

const JUNK_FILE_RE = /\b(return of hanuman|skyfall|adele|naruto|minecraft|ringtone)\b/i;
const GENERIC_UPLOADER_RE =
  /^(archival recording|unknown|bhojpurigeetmala|khushiji|lakshman ragde|sangeet wala|ashwani kumar|various|admin)$/i;

function matchTextScore(text: string, query: string): number {
  const cleanQ = normalizeSearchQuery(query);
  if (!cleanQ) return 0;
  const hay = text.toLowerCase();
  const compactQ = compactAlphaNum(cleanQ);
  const compactHay = compactAlphaNum(hay);
  let score = 0;

  if (hay.includes(cleanQ)) score += 120;
  if (compactQ.length >= 5 && compactHay.includes(compactQ)) score += 100;

  const words = cleanQ.split(/\s+/).filter((w) => w.length >= 2);
  const hayWords = hay.split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
  for (const w of words) {
    if (hayWords.includes(w)) score += 30;
    else if (matchesFuzzyTerm(hay, w)) score += 24;
    else if (w.length >= 3 && hayWords.some((hw) => foldRomanHindi(hw) === foldRomanHindi(w))) {
      score += 20;
    }
  }
  return score;
}

function candidateMatchScore(cand: ArchiveCandidate, query: string): number {
  // Include full path (folder/album name + filename) so "Anup Jalota/01 Janakinath.mp3" matches!
  return matchTextScore(`${cand.title} ${cand.name.replace(/[/._-]+/g, ' ')}`, query);
}

export function matchArchiveFolderFiles(
  doc: ArchiveDocMeta,
  meta: Record<string, unknown>,
  files: Array<Record<string, unknown>>,
  effectiveQuery: string,
  hasUserQuery: boolean
): Track[] {
  const candidates: ArchiveCandidate[] = [];

  for (const file of files) {
    const name = String(file.name || '').trim();
    const format = String(file.format || '').trim();
    if (!name) continue;
    const lowerName = name.toLowerCase();
    const lowerFmt = format.toLowerCase();
    if (lowerName.endsWith('.xml') || lowerName.endsWith('_spectrogram.png')) continue;

    const isMp3 = lowerFmt.includes('mp3') || lowerName.endsWith('.mp3');
    if (!isMp3) continue;

    const bitrate = parseArchiveBitrate(file.bitrate, format, name);
    if (bitrate < 48) continue;
    const quality = resolveMp3Quality(bitrate);
    const encodedPath = name.split('/').map(encodeURIComponent).join('/');
    const url = `${ARCHIVE_BASE}/download/${encodeURIComponent(doc.identifier)}/${encodedPath}`;
    const formatLabel = `MP3 ${bitrate}k`;
    const rawFileTitle = typeof file.title === 'string' ? file.title.trim() : '';
    const fileTitle =
      rawFileTitle && !/vintagesense\.com|songs\.pk|unknown/i.test(rawFileTitle)
        ? cleanTrackTitle(rawFileTitle)
        : cleanArchiveFileLabel(name);

    candidates.push({
      name,
      title: fileTitle || cleanArchiveFileLabel(name),
      url,
      quality,
      bitrateKbps: bitrate,
      formatLabel,
      durationSeconds: parseArchiveDuration(file.length),
      isMp3: true,
    });
  }

  if (candidates.length === 0) return [];

  const metaTitle = readArchiveString(meta.title) || doc.title || doc.identifier;
  const rawCreator = readArchiveString(meta.creator) || doc.creator || '';
  const folderHaystack = `${metaTitle} ${doc.title} ${rawCreator} ${doc.identifier.replace(/[_-]+/g, ' ')}`;
  const folderMatchScore = matchTextScore(folderHaystack, effectiveQuery);

  const scored = candidates.map((c) => ({
    cand: c,
    match: candidateMatchScore(c, effectiveQuery),
  }));

  scored.sort((a, b) => {
    if (b.match !== a.match) return b.match - a.match;
    const aShort = a.cand.durationSeconds > 0 && a.cand.durationSeconds < 30 ? 1 : 0;
    const bShort = b.cand.durationSeconds > 0 && b.cand.durationSeconds < 30 ? 1 : 0;
    if (aShort !== bShort) return aShort - bShort;
    const brDiff = b.cand.bitrateKbps - a.cand.bitrateKbps;
    if (brDiff !== 0) return brDiff;
    return a.cand.name.toLowerCase().localeCompare(b.cand.name.toLowerCase());
  });

  const isCompilation = COMPILATION_RE.test(metaTitle) || candidates.length >= 2;
  const isEvergreenMode = /evergreen/i.test(effectiveQuery);
  const maxPicksPerFolder =
    hasUserQuery || isEvergreenMode
      ? 6
      : candidates.length <= 3
        ? candidates.length
        : 1;

  // When Archive metadata identifies the requested artist/album at folder level,
  // include the folder's other real song files too. Many legacy collections put
  // the artist only in the folder/creator field, not in every MP3 filename.
  let picks = hasUserQuery
    ? folderMatchScore >= 24
      ? scored.filter((s) => !JUNK_FILE_RE.test(`${s.cand.title} ${s.cand.name}`)).slice(0, maxPicksPerFolder)
      : scored.filter((s) => s.match > 0).slice(0, maxPicksPerFolder)
    : scored.slice(0, maxPicksPerFolder);

  // If the folder ITSELF matches the searched artist/album (e.g. "Au91 - Old songs of Attaullah Khan-1",
  // "Anup Jalota Bhajans", "Chandan Dass") keep its real MP3 songs even when individual filenames don't
  // repeat the artist's name — while filtering out obvious mislabelled junk like "Return Of Hanuman" / "Skyfall".
  if (picks.length === 0) {
    if (hasUserQuery && folderMatchScore >= 24) {
      picks = scored
        .filter((s) => !JUNK_FILE_RE.test(`${s.cand.title} ${s.cand.name}`))
        .slice(0, maxPicksPerFolder);
    } else if (hasUserQuery) {
      return [];
    } else {
      picks = [scored[0]];
    }
  }
  if (picks.length === 0) return [];

  const cleanCreator = rawCreator && !GENERIC_UPLOADER_RE.test(rawCreator.trim())
    ? rawCreator.trim()
    : cleanTrackTitle(metaTitle).slice(0, 60) || 'Archival Recording';

  const baseTags = [...(doc.subjects.length > 0 ? doc.subjects : ['Archive', 'MP3'])];
  if (folderMatchScore >= 24) {
    baseTags.push(cleanTrackTitle(metaTitle));
  }

  const out: Track[] = [];
  for (let i = 0; i < picks.length; i += 1) {
    const { cand: best, match } = picks[i];
    const fallback =
      candidates.length > 1
        ? candidates.find((c) => c.url !== best.url && c.bitrateKbps <= best.bitrateKbps)
        : undefined;

    const useFileTitle =
      (hasUserQuery && match > 0 && best.title.length >= 3) ||
      (isCompilation && best.title.length >= 4);

    const finalTitle = cleanTrackTitle(useFileTitle ? best.title : metaTitle);
    const track: Track = {
      id: `archive:${doc.identifier}:${i}:${best.name.slice(-20)}`,
      title: finalTitle || metaTitle,
      artist: cleanCreator,
      source: 'archive',
      streamUrl: best.url,
      fallbackStreamUrl: !isCompilation ? fallback?.url : undefined,
      artworkUrl: `${ARCHIVE_BASE}/services/img/${encodeURIComponent(doc.identifier)}`,
      durationSeconds: best.durationSeconds,
      quality: best.quality,
      bitrateKbps: best.bitrateKbps,
      formatLabel: best.formatLabel,
      tags: baseTags,
      license: readArchiveString(meta.licenseurl) || doc.licenseUrl || 'Internet Archive Public MP3',
      downloads: doc.downloads,
      isMp3: true,
      archiveIdentifier: doc.identifier,
      archiveFileCount: candidates.length,
    };

    if (match >= 22 || folderMatchScore >= 24 || isRelevantMusicTrack(track, effectiveQuery)) {
      out.push(track);
    }
  }

  return out;
}

export function parseFullArchiveFolderFiles(
  identifier: string,
  meta: Record<string, unknown>,
  files: Array<Record<string, unknown>>
): { title: string; artist: string; tracks: Track[] } {
  const cleanId = identifier.trim();
  const folderTitle = readArchiveString(meta.title) || cleanId;
  const folderArtist = readArchiveString(meta.creator) || 'Archival Collection';
  const license = readArchiveString(meta.licenseurl) || 'Internet Archive Public MP3';
  const subjRaw = meta.subject;
  const subjects = Array.isArray(subjRaw)
    ? subjRaw.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 6)
    : typeof subjRaw === 'string' && subjRaw.trim()
      ? [subjRaw.trim()]
      : ['Archive', 'MP3'];

  const tracks: Track[] = [];
  const seenUrls = new Set<string>();

  for (let idx = 0; idx < files.length; idx += 1) {
    const file = files[idx];
    const name = String(file.name || '').trim();
    const format = String(file.format || '').trim();
    if (!name) continue;
    const lowerName = name.toLowerCase();
    const lowerFmt = format.toLowerCase();
    if (lowerName.endsWith('.xml') || lowerName.endsWith('_spectrogram.png')) continue;
    if (!lowerFmt.includes('mp3') && !lowerName.endsWith('.mp3')) continue;

    const bitrate = parseArchiveBitrate(file.bitrate, format, name);
    if (bitrate < 48) continue;
    const encodedPath = name.split('/').map(encodeURIComponent).join('/');
    const url = `${ARCHIVE_BASE}/download/${encodeURIComponent(cleanId)}/${encodedPath}`;
    if (seenUrls.has(url)) continue;
    seenUrls.add(url);

    const rawFileTitle = typeof file.title === 'string' ? file.title.trim() : '';
    const title =
      rawFileTitle && !/vintagesense\.com|songs\.pk|unknown/i.test(rawFileTitle)
        ? cleanTrackTitle(rawFileTitle)
        : cleanArchiveFileLabel(name);

    tracks.push({
      id: `archive:${cleanId}:full:${idx}`,
      title: title || cleanArchiveFileLabel(name),
      artist: folderArtist,
      source: 'archive',
      streamUrl: url,
      artworkUrl: `${ARCHIVE_BASE}/services/img/${encodeURIComponent(cleanId)}`,
      durationSeconds: parseArchiveDuration(file.length),
      quality: resolveMp3Quality(bitrate),
      bitrateKbps: bitrate,
      formatLabel: `MP3 ${bitrate}k`,
      tags: subjects,
      license,
      isMp3: true,
      archiveIdentifier: cleanId,
    });
  }

  tracks.sort((a, b) => a.title.toLowerCase().localeCompare(b.title.toLowerCase()));
  return {
    title: folderTitle,
    artist: folderArtist,
    tracks: tracks.map((t) => ({ ...t, archiveFileCount: tracks.length })),
  };
}
