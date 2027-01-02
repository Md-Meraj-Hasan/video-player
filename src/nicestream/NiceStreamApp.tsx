import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  Flame,
  FolderOpen,
  Heart,
  History,
  Home,
  ListMusic,
  Menu,
  Moon,
  Music,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  SkipBack,
  SkipForward,
  Smartphone,
  Sun,
  Trash2,
  Volume2,
  VolumeX,
  X,
  Monitor,
  Check,
} from 'lucide-react';
import { searchArchiveCollectionFolders, searchArchiveTracksDeep, type ArchiveDocMeta } from './archiveClient';
import { fetchAudiusArtistTracksPage, fetchAudiusPlaylistTracks, searchAudiusArtists, searchAudiusPlaylists, searchAudiusTracksDeep, type AudiusArtistProfile, type AudiusPlaylistCollection } from './audiusClient';
import { discoverSongMetadata, getCanonicalSongSearchQuery, type SongMetadataResult } from './songMetadataClient';
import ArchiveFolderModal from './ArchiveFolderModal';
import { fetchRelatedTracks } from './relatedRadio';
import {
  registerMediaSessionHandlers,
  requestNativePlayer,
  subscribeNativePlayerEvents,
  syncMediaMetadata,
  syncMediaPlaybackPosition,
} from './mediaSessionBridge';
import {
  cacheTrackOffline,
  deleteCachedTrack,
  getCachedBlobUrl,
  loadDownloadMeta,
  loadFavorites,
  loadHistory,
  loadPlaylists,
  loadTheme,
  saveDownloadMeta,
  saveFavorites,
  saveHistory,
  savePlaylists,
  saveTheme,
} from './libraryStorage';
import {
  cleanTrackTitle,
  compactAlphaNum,
  containsRtlText,
  DISCOVERY_TAGS,
  DiscoveryTag,
  formatBytes,
  formatDuration,
  isRelevantMusicTrack,
  Playlist,
  qualityBadge,
  rankTracksForSearch,
  sourceLabel,
  Track,
} from './types';

type TabId = 'home' | 'favorites' | 'downloads';

function TrackArtwork({
  url,
  title,
  size = 'md',
}: {
  url?: string;
  title: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const [failed, setFailed] = useState(false);
  const dim =
    size === 'sm' ? 'h-11 w-11 rounded-lg' : size === 'lg' ? 'h-48 w-48 rounded-2xl' : 'h-14 w-14 rounded-xl';
  const iconSize = size === 'sm' ? 'h-5 w-5' : size === 'lg' ? 'h-14 w-14' : 'h-6 w-6';

  useEffect(() => {
    setFailed(false);
  }, [url]);

  if (!url || failed) {
    return (
      <div
        className={`${dim} shrink-0 bg-[#23232e] dark:bg-[#23232e] flex items-center justify-center text-[#ff4d5a] border border-black/10 dark:border-white/5`}
        aria-label={title}
      >
        <Music className={iconSize} />
      </div>
    );
  }

  return (
    <img
      src={url}
      alt={title}
      loading="lazy"
      onError={() => setFailed(true)}
      className={`${dim} shrink-0 object-cover bg-[#1c1c26]`}
    />
  );
}

function trackIdentity(track: Track): string {
  return `${track.source}:${track.id}`;
}

const ARTIST_CATEGORY_MATCHERS: Record<string, RegExp> = {
  'sabbir kumar': /sabbir\s*kumar/i, 'kishore kumar': /kishore\s*kumar/i,
  'altaf raza': /altaf\s*raza/i, 'agam kumar nigam': /agam\s*kumar\s*nigam/i,
  'sonu nigam': /sonu\s*nigam/i, 'himesh reshammiya': /himesh\s*reshammiya/i,
  'kumar sanu': /kumar\s*sanu/i, 'udit narayan': /udit\s*narayan/i,
  'mohammed rafi': /moh(?:ammed|ammad|d)\s*rafi/i, mukesh: /mukesh/i,
  'babul supriyo': /babul\s*supriyo/i, 'abhijeet bhattacharya': /abhijeet\s*bhattacharya/i,
  'mika singh': /mika\s*singh/i, 'mohit chauhan': /mohit\s*chauhan/i,
  shaan: /shaan/i, 'lucky ali': /lucky\s*ali/i,
  'attaullah khan': /attaullah\s*khan|ataullah\s*khan/i,
  'younus algohar': /younus\s*(?:al\s*)?gohar|yunus\s*(?:al\s*)?gohar/i,
};
const CATEGORY_ARTIST_MATCHERS: Record<string, RegExp> = {
  gazal: /ghazal|gazal|mehdi hassan|ghulam ali|jagjit singh|farida khanum|attaullah|pankaj udhas|talat aziz|chandan dass|anup jalota|nayyara noor|iqbal bano/i,
  ghazal: /ghazal|gazal|mehdi hassan|ghulam ali|jagjit singh|farida khanum|attaullah|pankaj udhas|talat aziz|chandan dass|anup jalota|nayyara noor|iqbal bano/i,
  qawwali: /qawwali|qawali|nusrat fateh ali khan|sabri brothers|rahat fateh ali khan|aziz mian|wadali brothers|abida parveen|younus.*gohar|yunus.*gohar/i,
  sufi: /sufi|sufiana|sufiyana|sufi kalam|qawwali|nusrat fateh ali khan|abida parveen|younus.*gohar|yunus.*gohar|attaullah/i,
  urdu: /urdu|pakistani|mehdi hassan|ghulam ali|jagjit singh|farida khanum|iqbal bano|abida parveen|nusrat fateh ali khan|younus.*gohar|yunus.*gohar|attaullah/i,
  hindi: /hindi|bollywood|kishore kumar|lata mangeshkar|mohammed rafi|mukesh|asha bhosle|kumar sanu|udit narayan|sonu nigam/i,
  popular: /popular|trending|chartbuster|top hits|most played|\bhits\b/i,
  'hits everygreen': /evergreen|sadabahar|oldies|golden era|kishore kumar|lata mangeshkar|mohammed rafi|mukesh|asha bhosle|kumar sanu|udit narayan/i,
  best90s: /\b90s\b|1990s|ninety.?s|199[0-9]/i,
  best20s: /\b2000s\b|\b2010s\b|\b2020s\b|200[0-9]|201[0-9]|202[0-9]/i,
  instruments: /instrumental|instrumentals|karaoke|music only|background score|classical instrumental/i,
};
function matchesSelectedCategory(track: Track, selectedTag: string): boolean {
  const key = selectedTag.trim().toLowerCase();
  if (!key || key === 'all' || key === 'movie' || key === 'album') return true;
  const haystack = [track.title, track.artist, ...track.tags].join(' ');
  const artistMatcher = ARTIST_CATEGORY_MATCHERS[key];
  if (artistMatcher) return artistMatcher.test(haystack);
  const categoryMatcher = CATEGORY_ARTIST_MATCHERS[key];
  if (categoryMatcher) return categoryMatcher.test(haystack);
  return true;
}

const YOUNUS_OFFICIAL_KALAM = [
  { title: 'Chehra e Gohar Shahi', videoId: 'QfoQuILyPd4', appleUrl: 'https://music.apple.com/us/album/chehra-e-gohar-shahi-single/6845501581' },
  { title: 'Riaz E Mann', appleUrl: 'https://music.apple.com/us/album/riaz-e-mann/1833001514?i=1833001518' },
  { title: 'Ho Ke Zam Zaat e Gohar Mein (Echoes of Zikr)', videoId: '7P1zePhwemk', appleUrl: 'https://music.apple.com/us/artist/younus-algohar/413938072' },
  { title: 'Main Ne Gohar Ko Paya Hai', videoId: 'eyH-J8u5W7M', appleUrl: 'https://music.apple.com/us/album/main-ne-gohar-ko-paya-hai/1598172471?i=1598172472' },
  { title: 'Gohar Ki Azmat', videoId: '6Bsr_hVAPAk', appleUrl: 'https://music.apple.com/us/artist/younus-algohar/413938072' },
] as const;

function normalizeArtistSearchText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

const SONG_SEARCH_QUERY_ALIASES: Record<string, string[]> = {
  'vaada hai ye': [
    'Vaada Hai Yeh',
    'Wada Hai Ye',
    'Vaada Hai Yeh Vaada',
    'Vaada Hai Yeh Vaada Hai Yeh',
    'Vaada Hai Yeh Udit Narayan Alka Yagnik Kumar Sanu',
    'Vaada Hai Yeh Sonu Nigam',
    'Vaada 2005 Vaada Hai Yeh',
  ],
  'vaada hai yeh': [
    'Vaada Hai Ye',
    'Wada Hai Ye',
    'Vaada Hai Yeh Udit Narayan Alka Yagnik Kumar Sanu',
    'Vaada 2005 Vaada Hai Yeh',
  ],
  'wada hai ye': [
    'Vaada Hai Ye',
    'Vaada Hai Yeh',
    'Vaada Hai Yeh Udit Narayan Alka Yagnik Kumar Sanu',
  ],
  'tham ke baras': [
    'Tham Ke Baras Male',
    'Tham Ke Baras Female',
    'Mere Mehboob Tham Ke Baras',
    'Kumar Sanu Tham Ke Baras',
    'Alka Yagnik Tham Ke Baras',
    'Tham Ke Baras Raj Kumar Satish',
  ],
  'tham ke baras male': [
    'Tham Ke Baras Kumar Sanu',
    'Mere Mehboob Tham Ke Baras Male',
  ],
  'tham ke baras female': [
    'Tham Ke Baras Alka Yagnik',
    'Mere Mehboob Tham Ke Baras Female',
  ],
};

function getKnownSongSearchAliases(query: string): string[] {
  return SONG_SEARCH_QUERY_ALIASES[normalizeArtistSearchText(query)] || [];
}

function artistCatalogueDuplicateKey(track: Track): string {
  const url = track.streamUrl.trim().toLowerCase();
  const title = compactAlphaNum(cleanTrackTitle(track.title));
  const artist = compactAlphaNum(track.artist);
  const versionText = `${track.title} ${track.tags.join(' ')}`;
  // Normalize version labels into the identity so duplicate copies from
  // different providers collapse, while separately labelled editions survive.
  const version = (versionText.match(/\b(live|remix|unplugged|acoustic|instrumental|karaoke|cover|sped[ -]?up|slowed|reverb|extended|radio[ -]?edit|dj[ -]?mix|demo|remaster(?:ed)?|mono|stereo)\b/gi) || [])
    .map((label) => label.toLowerCase().replace(/\s+/g, ' ').trim())
    .sort()
    .join('+');
  if (title && artist && !/^(unknownartist|variousartists|independentartist|nicestream)$/.test(artist)) {
    return `song:${title}:${artist}:${version || 'original'}`;
  }
  return url ? `url:${url}` : `id:${track.source}:${track.id}`;
}

export default function NiceStreamApp() {
  const [theme, setTheme] = useState<'dark' | 'light'>(loadTheme);
  const [activeTab, setActiveTab] = useState<TabId>('home');
  const [selectedTag, setSelectedTag] = useState<DiscoveryTag>('All');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [metadataSearchQuery, setMetadataSearchQuery] = useState('');
  const [metadataResult, setMetadataResult] = useState<SongMetadataResult | null>(null);
  const [metadataError, setMetadataError] = useState<string | null>(null);
  const [phonePreview, setPhonePreview] = useState(false);

  const [tracks, setTracks] = useState<Track[]>([]);
  const [collectionSearchResults, setCollectionSearchResults] = useState<ArchiveDocMeta[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [scanProgress, setScanProgress] = useState<string | null>(null);
  const [hasMoreResults, setHasMoreResults] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [favorites, setFavorites] = useState<Track[]>(loadFavorites);
  const [history, setHistory] = useState<Track[]>(loadHistory);
  const [playlists, setPlaylists] = useState<Playlist[]>(loadPlaylists);
  const [downloads, setDownloads] = useState<Track[]>(loadDownloadMeta);
  const [cachingId, setCachingId] = useState<string | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [playlistModalTrack, setPlaylistModalTrack] = useState<Track | null>(null);
  const [openFolderId, setOpenFolderId] = useState<string | null>(null);
  const [audiusArtists, setAudiusArtists] = useState<AudiusArtistProfile[]>([]);
  const [audiusArtistsLoading, setAudiusArtistsLoading] = useState(false);
  const [audiusArtistsError, setAudiusArtistsError] = useState<string | null>(null);
  const [selectedAudiusArtist, setSelectedAudiusArtist] = useState<AudiusArtistProfile | null>(null);
  const selectedAudiusArtistRef = useRef<AudiusArtistProfile | null>(null);
  const [audiusArtistTracks, setAudiusArtistTracks] = useState<Track[]>([]);
  const [officialYounusVideoId, setOfficialYounusVideoId] = useState<string | null>(null);
  const [audiusArtistLoading, setAudiusArtistLoading] = useState(false);
  const [audiusArtistLoadingMore, setAudiusArtistLoadingMore] = useState(false);
  const [audiusArtistHasMore, setAudiusArtistHasMore] = useState(false);
  const [audiusArtistNextOffset, setAudiusArtistNextOffset] = useState(100);
  const [archiveArtistPages, setArchiveArtistPages] = useState<Array<{ query: string; nextPage: number; hasMore: boolean }>>([]);
  const [archiveArtistLoadingMore, setArchiveArtistLoadingMore] = useState(false);
  const [audiusArtistError, setAudiusArtistError] = useState<string | null>(null);
  const [audiusCollections, setAudiusCollections] = useState<AudiusPlaylistCollection[]>([]);
  const [audiusCollectionsLoading, setAudiusCollectionsLoading] = useState(false);
  const [audiusCollectionsError, setAudiusCollectionsError] = useState<string | null>(null);
  const [selectedAudiusCollection, setSelectedAudiusCollection] = useState<AudiusPlaylistCollection | null>(null);
  const [audiusCollectionTracks, setAudiusCollectionTracks] = useState<Track[]>([]);
  const [audiusCollectionLoading, setAudiusCollectionLoading] = useState(false);
  const [audiusCollectionError, setAudiusCollectionError] = useState<string | null>(null);

  const [notice, setNotice] = useState<string | null>(null);

  // Audio playback state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const nativePlaybackRef = useRef(false);
  const preloadRef = useRef<HTMLAudioElement | null>(null);
  const blobUrlRef = useRef<string | null>(null);
  const usedFallbackRef = useRef<Set<string>>(new Set());

  const [queue, setQueue] = useState<Track[]>([]);
  const [currentIndex, setCurrentIndex] = useState<number>(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [isLoadingRelated, setIsLoadingRelated] = useState(false);
  const [radioMode, setRadioMode] = useState<'default' | 'evergreen' | 'related'>('default');
  const [positionSec, setPositionSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [bufferedSec, setBufferedSec] = useState(0);
  const [volume, setVolume] = useState(0.9);
  const [muted, setMuted] = useState(false);

  const currentTrack = currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex] : null;
  const favoriteIds = useMemo(() => new Set(favorites.map(trackIdentity)), [favorites]);
  const downloadIds = useMemo(() => new Set(downloads.map(trackIdentity)), [downloads]);

  // Derive an artist index from the currently selected online category. Selecting
  // an artist then reuses the normal cross-provider search and playback pipeline.
  const categoryArtists = useMemo(() => {
    if (selectedTag === 'All' || debouncedQuery.trim()) return [];
    const counts = new Map<string, number>();
    for (const track of tracks) {
      const artist = track.artist.trim();
      if (!artist || /^(independent artist|unknown artist|various artists|nice.?stream)$/i.test(artist)) continue;
      counts.set(artist, (counts.get(artist) || 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 24);
  }, [tracks, selectedTag, debouncedQuery]);

  // Group the online Internet Archive results into browsable folders for the
  // selected category. These are real Archive identifiers already returned by
  // the provider, never locally scanned phone folders.
  const categoryArchiveCollections = useMemo(() => {
    if (selectedTag === 'All' || debouncedQuery.trim()) return [];
    const groups = new Map<string, { count: number; title: string }>();
    for (const track of tracks) {
      if (track.source !== 'archive' || !track.archiveIdentifier) continue;
      const id = track.archiveIdentifier.trim();
      if (!id) continue;
      const existing = groups.get(id);
      groups.set(id, {
        count: Math.max(existing?.count || 0, track.archiveFileCount || 1),
        title: existing?.title || id.replace(/[_-]+/g, ' '),
      });
    }
    return [...groups.entries()]
      .map(([identifier, value]) => ({ identifier, ...value }))
      .sort((a, b) => b.count - a.count || a.title.localeCompare(b.title))
      .slice(0, 18);
  }, [tracks, selectedTag, debouncedQuery]);

  useEffect(() => {
    if (activeTab !== 'home' || selectedTag === 'All' || debouncedQuery.trim()) {
      setAudiusArtists([]);
      setAudiusArtistsError(null);
      setAudiusArtistsLoading(false);
      return;
    }
    const controller = new AbortController();
    setAudiusArtistsLoading(true);
    setAudiusArtistsError(null);
    searchAudiusArtists(selectedTag, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setAudiusArtists(items);
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setAudiusArtists([]);
          setAudiusArtistsError(error instanceof Error ? error.message : 'Unable to load Audius artists.');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setAudiusArtistsLoading(false);
      });
    return () => controller.abort();
  }, [activeTab, selectedTag, debouncedQuery]);

  useEffect(() => {
    if (activeTab !== 'home' || selectedTag === 'All' || debouncedQuery.trim()) {
      setAudiusCollections([]);
      setAudiusCollectionsError(null);
      setAudiusCollectionsLoading(false);
      return;
    }
    const controller = new AbortController();
    setAudiusCollectionsLoading(true);
    setAudiusCollectionsError(null);
    searchAudiusPlaylists(selectedTag, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setAudiusCollections(items);
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setAudiusCollections([]);
          setAudiusCollectionsError(error instanceof Error ? error.message : 'Unable to load Audius playlists.');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setAudiusCollectionsLoading(false);
      });
    return () => controller.abort();
  }, [activeTab, selectedTag, debouncedQuery]);

  useEffect(() => {
    selectedAudiusArtistRef.current = selectedAudiusArtist;
  }, [selectedAudiusArtist]);

  useEffect(() => {
    if (!selectedAudiusCollection) {
      setAudiusCollectionTracks([]);
      setAudiusCollectionError(null);
      return;
    }
    const controller = new AbortController();
    setAudiusCollectionLoading(true);
    setAudiusCollectionError(null);
    fetchAudiusPlaylistTracks(selectedAudiusCollection.id, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setAudiusCollectionTracks(items);
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setAudiusCollectionTracks([]);
          setAudiusCollectionError(error instanceof Error ? error.message : 'Unable to load this Audius playlist.');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setAudiusCollectionLoading(false);
      });
    return () => controller.abort();
  }, [selectedAudiusCollection]);

  useEffect(() => {
    if (!selectedAudiusArtist) {
      setAudiusArtistTracks([]);
      setAudiusArtistError(null);
      return;
    }
    const controller = new AbortController();
    setAudiusArtistLoading(true);
    setAudiusArtistError(null);
    setAudiusArtistTracks([]);
    setAudiusArtistHasMore(false);
    setAudiusArtistNextOffset(100);
    setArchiveArtistPages([]);
    const loadArtistCatalogues = async () => {
      const artistIdentity = `${selectedAudiusArtist.name} ${selectedAudiusArtist.handle}`;
      const isAttaullah = /attaullah|ataullah/i.test(artistIdentity);
      const isYounusAlGohar = selectedAudiusArtist.id === 'nicestream:younus-algohar' || /younus|yunus/i.test(artistIdentity) && /gohar/i.test(artistIdentity);
      const archiveNames = isAttaullah
        ? ['Attaullah Khan', 'Attaullah Khan Esakhelvi', 'Attaullah Khan Niazi', 'Ataullah Khan']
        : isYounusAlGohar
          ? ['Younus AlGohar', 'Yunus Al Gohar', 'Younus Al Gohar', 'Younus Gohar', 'Riaz E Mann', 'Main Ne Gohar Ko Paya Hai', 'Ho Ke Zam Zaat e Gohar Mein', 'Chehra e Gohar Shahi', 'Gohar Ki Azmat']
          : [selectedAudiusArtist.name];
      const audiusRequest = isYounusAlGohar
        ? searchAudiusTracksDeep('Younus AlGohar', undefined, {
            maxAutoPages: 4,
            targetMinMatches: 12,
            limit: 24,
            signal: controller.signal,
            additionalQueries: ['Yunus Al Gohar', 'Younus Al Gohar', 'Younus Gohar', 'Riaz E Mann', 'Main Ne Gohar Ko Paya Hai', 'Ho Ke Zam Zaat e Gohar Mein', 'Chehra e Gohar Shahi', 'Gohar Ki Azmat'],
          })
        : fetchAudiusArtistTracksPage(selectedAudiusArtist.id, controller.signal);
      const [audiusResult, ...archiveResults] = await Promise.allSettled([
        audiusRequest,
        ...archiveNames.map((artistName) => searchArchiveTracksDeep(artistName, undefined, {
          maxAutoPages: 4,
          targetMinMatches: 12,
          rowsPerPage: 24,
          signal: controller.signal,
        })),
      ]);
      if (controller.signal.aborted) return;
      const combined: Track[] = [];
      const seen = new Set<string>();
      const catalogueResults = [audiusResult, ...archiveResults];
      for (const result of catalogueResults) {
        if (result.status !== 'fulfilled') continue;
        const items = 'tracks' in result.value ? result.value.tracks : result.value;
        for (const track of items) {
          if (isYounusAlGohar) {
            const trackText = normalizeArtistSearchText([track.title, track.artist, ...track.tags].join(' '));
            const knownTitle = YOUNUS_OFFICIAL_KALAM.some((item) => normalizeArtistSearchText(track.title).includes(normalizeArtistSearchText(item.title)));
            if (!knownTitle && !/younus|yunus|algohar|al gohar/i.test(trackText)) continue;
          }
          const key = artistCatalogueDuplicateKey(track);
          if (seen.has(key)) continue;
          seen.add(key);
          combined.push(track);
        }
      }
      setAudiusArtistTracks(combined);
      setArchiveArtistPages(archiveResults.flatMap((result, index) => result.status === 'fulfilled' ? [{ query: archiveNames[index], nextPage: result.value.nextPage, hasMore: result.value.hasMore }] : []));
      const firstPageFull = audiusResult.status === 'fulfilled' && audiusResult.value.hasMore;
      setAudiusArtistHasMore(firstPageFull);
      setAudiusArtistNextOffset(firstPageFull
        ? ('nextOffset' in audiusResult.value ? audiusResult.value.nextOffset : 100)
        : 0);
      if (combined.length === 0 && catalogueResults.every((result) => result.status === 'rejected')) {
        setAudiusArtistError('Both online artist catalogues are temporarily unavailable.');
      }
    };
    void loadArtistCatalogues().catch((error) => {
      if (!controller.signal.aborted) setAudiusArtistError(error instanceof Error ? error.message : 'Unable to load this artist.');
    }).finally(() => {
      if (!controller.signal.aborted) setAudiusArtistLoading(false);
    });
    return () => controller.abort();
  }, [selectedAudiusArtist]);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 3200);
    return () => window.clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    saveTheme(theme);
  }, [theme]);

  // Keep the original app's dark/light appearance in sync with Nice Multimedia's theme selector.
  useEffect(() => {
    const onParentTheme = (event: MessageEvent) => {
      if (event.data?.type !== 'nice-stream-theme') return;
      const parentTheme = String(event.data.theme || 'default');
      setTheme(parentTheme === 'ice' || parentTheme === 'silver' ? 'light' : 'dark');
    };
    window.addEventListener('message', onParentTheme);
    return () => window.removeEventListener('message', onParentTheme);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 450);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = muted ? 0 : volume;
    if (nativePlaybackRef.current) {
      void requestNativePlayer('setVolume', { volume: muted ? 0 : volume }).catch(() => {});
    }
  }, [volume, muted]);

  const requestIdRef = useRef(0);
  const searchAbortRef = useRef<AbortController | null>(null);
  const audiusCursorRef = useRef({ offset: 0, hasMore: false });
  const archiveCursorRef = useRef({ page: 1, hasMore: false });
  const evergreenRadioRef = useRef(false);
  const relatedRadioRef = useRef(false);
  const relatedAbortRef = useRef<AbortController | null>(null);
  const relatedReqIdRef = useRef(0);
  const lastSearchSeedRef = useRef('');
  const metadataAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    metadataAbortRef.current?.abort();
    setMetadataSearchQuery('');
    setMetadataResult(null);
    setMetadataError(null);
    if (debouncedQuery.length < 3) return;

    const controller = new AbortController();
    metadataAbortRef.current = controller;
    void discoverSongMetadata(debouncedQuery, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (!result || result.candidates.length === 0) {
        setMetadataError('Song identification service could not identify a match. Searching the original phrase instead.');
        return;
      }
      setMetadataResult(result);
      const canonicalQuery = getCanonicalSongSearchQuery(result);
      if (canonicalQuery && canonicalQuery.toLowerCase() !== debouncedQuery.toLowerCase()) {
        setMetadataSearchQuery(canonicalQuery);
      }
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setMetadataError(error instanceof Error ? error.message : 'Song identification service request failed.');
    });
    return () => controller.abort();
  }, [debouncedQuery]);

  const loadCatalog = useCallback(async (append = false) => {
    if (append && isLoadingMore) return;
    const searchQuery = metadataSearchQuery || debouncedQuery;
    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;
    const myReqId = ++requestIdRef.current;

    if (append) {
      setIsLoadingMore(true);
      setScanProgress('Scanning next pages...');
    } else {
      audiusCursorRef.current = { offset: 0, hasMore: false };
      archiveCursorRef.current = { page: 1, hasMore: false };
      setIsLoading(true);
      setHasMoreResults(false);
      setScanProgress(searchQuery ? `Deep searching "${searchQuery}"...` : null);
    }
    setLoadError(null);

    const folderOnlySearch = activeTab === 'home' && !!searchQuery.trim() && (selectedTag === 'Movie' || selectedTag === 'Album');
    if (folderOnlySearch) {
      setTracks([]);
      setCollectionSearchResults([]);
      setHasMoreResults(false);
      setScanProgress(`Searching matching ${selectedTag.toLowerCase()} folders…`);
      try {
        const folders = await searchArchiveCollectionFolders(searchQuery, selectedTag, controller.signal);
        if (myReqId !== requestIdRef.current || controller.signal.aborted) return;
        setCollectionSearchResults(folders);
      } catch (error) {
        if (myReqId === requestIdRef.current && !controller.signal.aborted) {
          setLoadError(error instanceof Error ? error.message : 'Unable to search Archive folders.');
        }
      } finally {
        if (myReqId === requestIdRef.current && !controller.signal.aborted) {
          setScanProgress(null);
          setIsLoading(false);
          setIsLoadingMore(false);
        }
      }
      return;
    }
    setCollectionSearchResults([]);

    const allowAudius = true;
    const allowArchive = true;

    const wantAudius = allowAudius && (!append || audiusCursorRef.current.hasMore);
    const wantArchive = allowArchive && (!append || archiveCursorRef.current.hasMore);

    if (!wantAudius && !wantArchive) {
      setIsLoading(false);
      setIsLoadingMore(false);
      setScanProgress(null);
      setHasMoreResults(false);
      return;
    }

    const effectiveTag =
      selectedTag === 'All' ? undefined : selectedTag;

    const effectiveQuery = searchQuery;
    const relevanceQueries = [...new Set([
      effectiveQuery,
      debouncedQuery,
      ...(metadataResult?.queries || []),
      ...(metadataResult?.candidates || []).flatMap((candidate) => [
        candidate.title,
        candidate.artist,
        ...(candidate.aliases || []),
      ]),
    ].map((value) => String(value || '').trim()).filter((value) => value.length >= 2))];
    const matchesSearch = (track: Track) =>
      !relevanceQueries.length || relevanceQueries.some((candidate) => isRelevantMusicTrack(track, candidate));
    // Category/artist selection must also drive ordering, even when the search box is empty.
    const rankingQuery = effectiveQuery || (selectedTag === 'All' ? '' : selectedTag);
    const onProgress = (msg: string) => {
      if (myReqId === requestIdRef.current && !controller.signal.aborted) {
        setScanProgress(msg);
      }
    };

    const mergeIntoTracks = (freshRaw: Track[], replaceBase: boolean) => {
      if (myReqId !== requestIdRef.current || controller.signal.aborted) return;
      const filteredFresh = freshRaw.filter((t) => {
        if (t.isMp3 === false || t.quality === 'flac') return false;
        return matchesSelectedCategory(t, selectedTag) && matchesSearch(t);
      });
      if (filteredFresh.length === 0 && !replaceBase) return;
      setTracks((prev) => {
        const baseList = replaceBase ? [] : prev;
        const seenIds = new Set<string>();
        const seenUrls = new Set<string>();
        const merged: Track[] = [];
        for (const t of [...baseList, ...filteredFresh]) {
          if (seenIds.has(trackIdentity(t)) || seenUrls.has(t.streamUrl)) continue;
          seenIds.add(trackIdentity(t));
          seenUrls.add(t.streamUrl);
          merged.push(t);
        }
        return rankTracksForSearch(merged, rankingQuery);
      });
      if (evergreenRadioRef.current && selectedTag === 'hits everygreen' && !debouncedQuery && filteredFresh.length > 0) {
        setQueue((prevQueue) => {
          const seenIds = new Set(prevQueue.map(trackIdentity));
          const seenUrls = new Set(prevQueue.map((t) => t.streamUrl));
          const additions = filteredFresh.filter((t) => !seenIds.has(trackIdentity(t)) && !seenUrls.has(t.streamUrl));
          return additions.length > 0 ? [...prevQueue, ...additions] : prevQueue;
        });
      }
      if (filteredFresh.length > 0 && !append) {
        setIsLoading(false);
      }
    };

    let streamedAny = false;
    const onPartialTracks = (batch: Track[]) => {
      if (myReqId !== requestIdRef.current || controller.signal.aborted) return;
      const firstReplace = !append && !streamedAny;
      if (firstReplace) streamedAny = true;
      mergeIntoTracks(batch, firstReplace);
    };

    const audiusTask = wantAudius
      ? searchAudiusTracksDeep(searchQuery, effectiveTag, {
          startOffset: append ? audiusCursorRef.current.offset : 0,
          maxAutoPages: append ? 2 : searchQuery ? 4 : 1,
          additionalQueries: !append ? [
            ...getKnownSongSearchAliases(searchQuery),
            ...(metadataResult?.queries || []),
            ...(metadataResult?.candidates || []).flatMap((candidate) => [
              candidate.title,
              candidate.artist && candidate.title ? `${candidate.artist} ${candidate.title}` : '',
              candidate.album && candidate.title ? `${candidate.title} ${candidate.album}` : '',
              ...(candidate.aliases || []),
            ]),
          ].filter(Boolean) : [],
          targetMinMatches: append ? 10 : 8,
          limit: 25,
          signal: controller.signal,
          onProgress,
          onPartialTracks,
        })
      : null;

    const archiveTask = wantArchive
      ? searchArchiveTracksDeep(searchQuery, effectiveTag, {
          startPage: append ? archiveCursorRef.current.page : 1,
          maxAutoPages: append ? 3 : searchQuery ? 6 : 2,
          additionalQueries: !append ? [
            ...(metadataResult?.queries || []),
            ...(metadataResult?.candidates || []).flatMap((candidate) => [
              candidate.title,
              candidate.artist && candidate.title ? `${candidate.artist} ${candidate.title}` : '',
              candidate.album && candidate.title ? `${candidate.title} ${candidate.album}` : '',
              ...(candidate.aliases || []),
            ]),
          ].filter(Boolean) : [],
          targetMinMatches: append ? 12 : searchQuery ? 12 : 8,
          rowsPerPage: 18,
          signal: controller.signal,
          onProgress,
          onPartialTracks,
        })
      : null;

    const [audiusRes, archiveRes] = await Promise.allSettled([
      audiusTask ?? Promise.resolve(null),
      archiveTask ?? Promise.resolve(null),
    ]);

    if (myReqId !== requestIdRef.current || controller.signal.aborted) {
      return;
    }

    const incoming: Track[] = [];
    const errors: string[] = [];

    if (audiusRes.status === 'fulfilled' && audiusRes.value) {
      audiusCursorRef.current = {
        offset: audiusRes.value.nextOffset,
        hasMore: audiusRes.value.hasMore,
      };
      incoming.push(...audiusRes.value.tracks);
    } else if (
      audiusRes.status === 'rejected' &&
      !(audiusRes.reason instanceof DOMException && audiusRes.reason.name === 'AbortError')
    ) {
      audiusCursorRef.current.hasMore = false;
      errors.push(audiusRes.reason instanceof Error ? audiusRes.reason.message : 'Audius error');
    }

    if (archiveRes.status === 'fulfilled' && archiveRes.value) {
      archiveCursorRef.current = {
        page: archiveRes.value.nextPage,
        hasMore: archiveRes.value.hasMore,
      };
      incoming.push(...archiveRes.value.tracks);
    } else if (
      archiveRes.status === 'rejected' &&
      !(archiveRes.reason instanceof DOMException && archiveRes.reason.name === 'AbortError')
    ) {
      archiveCursorRef.current.hasMore = false;
      errors.push(archiveRes.reason instanceof Error ? archiveRes.reason.message : 'Archive error');
    }

    const filteredIncoming = incoming.filter((t) => {
      if (t.isMp3 === false || t.quality === 'flac') return false;
      return matchesSearch(t);
    });

    mergeIntoTracks(incoming, !append && !streamedAny);

    const moreLeft =
      (allowAudius && audiusCursorRef.current.hasMore) ||
      (allowArchive && archiveCursorRef.current.hasMore);
    setHasMoreResults(moreLeft);

    if (!append && filteredIncoming.length === 0 && errors.length > 0) {
      setLoadError(`Could not reach open MP3 APIs (${errors.join(' · ')}).`);
    } else if (append && filteredIncoming.length === 0) {
      showNotice(
        moreLeft
          ? 'No new matching songs on those pages — tap again to scan deeper.'
          : 'Reached the end of matching pages.'
      );
    }

    setScanProgress(null);
    setIsLoading(false);
    setIsLoadingMore(false);
  }, [debouncedQuery, metadataSearchQuery, metadataResult, selectedTag, isLoadingMore, showNotice]);

  useEffect(() => {
    void loadCatalog(false);
    return () => {
      searchAbortRef.current?.abort();
    };
  }, [debouncedQuery, metadataSearchQuery, selectedTag]);

  const recordPlayed = useCallback((track: Track) => {
    setHistory((prev) => {
      const next = [{ ...track, addedAtMs: Date.now() }, ...prev.filter((t) => trackIdentity(t) !== trackIdentity(track))].slice(
        0,
        50
      );
      saveHistory(next);
      return next;
    });
  }, []);

  const loadAndPlayAt = useCallback(
    async (list: Track[], index: number, forceUrl?: string) => {
      const audio = audioRef.current;
      const track = list[index];
      if (!track) return;

      setIsBuffering(true);
      setPositionSec(0);
      setDurationSec(track.durationSeconds || 0);
      setBufferedSec(0);

      // In Nice Multimedia, stream remote audio through the Android Media3 foreground service.
      // This keeps playback alive when the WebView is backgrounded or the screen is locked.
      if (window.parent !== window && !forceUrl) {
        try {
          await requestNativePlayer('setQueue', {
            items: list.map((item) => ({
              id: item.id,
              uri: item.streamUrl,
              title: cleanTrackTitle(item.title),
              artist: item.artist || 'NiceStream',
            })),
            startIndex: index,
          });
          nativePlaybackRef.current = true;
          setIsPlaying(true);
          setIsBuffering(false);
          recordPlayed(track);
          return;
        } catch {
          nativePlaybackRef.current = false;
          // Browser preview or an unavailable native service: fall back to the original HTML audio path.
        }
      }

      if (!audio) {
        setIsPlaying(false);
        setIsBuffering(false);
        return;
      }

      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }

      let playUrl = forceUrl || track.streamUrl;
      if (!forceUrl && downloadIds.has(trackIdentity(track))) {
        const cachedUrl = await getCachedBlobUrl(track);
        if (cachedUrl) {
          blobUrlRef.current = cachedUrl;
          playUrl = cachedUrl;
        }
      }

      audio.src = playUrl;
      audio.load();
      try {
        await audio.play();
        setIsPlaying(true);
        recordPlayed(track);
      } catch {
        setIsPlaying(false);
        setIsBuffering(false);
      }

      // Preload next track metadata cleanly
      const nextTrack = list[index + 1];
      if (preloadRef.current && nextTrack) {
        preloadRef.current.src = nextTrack.streamUrl;
        preloadRef.current.load();
      }
    },
    [downloadIds, recordPlayed]
  );

  const loadRelatedIntoQueue = useCallback(
    async (seed: Track, baseQueue: Track[], searchedQuery: string, autoPlayNext = false) => {
      relatedAbortRef.current?.abort();
      const controller = new AbortController();
      relatedAbortRef.current = controller;
      const myId = ++relatedReqIdRef.current;
      setIsLoadingRelated(true);
      try {
        const related = await fetchRelatedTracks(
          seed,
          baseQueue,
          searchedQuery,
          controller.signal
        );
        if (myId !== relatedReqIdRef.current || controller.signal.aborted) return;
        if (related.length > 0) {
          setQueue((prev) => {
            const seenIds = new Set(prev.map(trackIdentity));
            const seenUrls = new Set(prev.map((t) => t.streamUrl));
            const fresh = related.filter(
              (t) => !seenIds.has(trackIdentity(t)) && !seenUrls.has(t.streamUrl)
            );
            const updated = fresh.length > 0 ? [...prev, ...fresh] : prev;
            if (preloadRef.current && fresh.length > 0 && prev.length === 1) {
              preloadRef.current.src = fresh[0].streamUrl;
              preloadRef.current.load();
            }
            if (autoPlayNext && fresh.length > 0) {
              const nextIdx = prev.length;
              window.setTimeout(() => {
                setCurrentIndex(nextIdx);
                void loadAndPlayAt(updated, nextIdx);
              }, 0);
            }
            return updated;
          });
        }
      } catch {
        // Ignore aborted or failed related fetch silently.
      } finally {
        if (myId === relatedReqIdRef.current && !controller.signal.aborted) {
          setIsLoadingRelated(false);
        }
      }
    },
    [loadAndPlayAt]
  );

  const playTrack = useCallback(
    (
      track: Track,
      contextList: Track[],
      mode?: 'default' | 'evergreen' | 'related'
    ) => {
      const resolvedMode: 'default' | 'evergreen' | 'related' =
        mode ??
        (activeTab === 'home' && debouncedQuery.length > 0
          ? 'related'
          : activeTab === 'home' && selectedTag === 'hits everygreen' && !debouncedQuery
            ? 'evergreen'
            : 'default');

      if (currentTrack?.source === track.source && currentTrack?.id === track.id) {
        if (nativePlaybackRef.current) {
          const action = isPlaying ? 'pause' : 'resume';
          void requestNativePlayer(action).then(() => setIsPlaying(!isPlaying)).catch(() => {
            nativePlaybackRef.current = false;
            showNotice('Native player disconnected. Tap Play to reconnect.');
          });
        } else if (audioRef.current) {
          if (isPlaying) {
            audioRef.current.pause();
            setIsPlaying(false);
          } else {
            void audioRef.current.play();
            setIsPlaying(true);
          }
        }
        return;
      }

      relatedAbortRef.current?.abort();
      evergreenRadioRef.current = resolvedMode === 'evergreen';
      relatedRadioRef.current = resolvedMode === 'related';
      setRadioMode(resolvedMode);
      usedFallbackRef.current.delete(track.id);

      if (resolvedMode === 'related') {
        lastSearchSeedRef.current = debouncedQuery;
        const singleQueue = [track];
        setQueue(singleQueue);
        setCurrentIndex(0);
        void loadAndPlayAt(singleQueue, 0);
        void loadRelatedIntoQueue(track, singleQueue, debouncedQuery, false);
        showNotice(`Playing "${track.title}" · Loading related songs next...`);
        return;
      }

      const nextQueue = contextList.length > 0 ? contextList : [track];
      let idx = nextQueue.findIndex((t) => trackIdentity(t) === trackIdentity(track));
      let finalQueue = nextQueue;
      if (idx < 0) {
        finalQueue = [track, ...nextQueue];
        idx = 0;
      }
      setQueue(finalQueue);
      setCurrentIndex(idx);
      void loadAndPlayAt(finalQueue, idx);
    },
    [
      currentTrack,
      isPlaying,
      loadAndPlayAt,
      loadRelatedIntoQueue,
      activeTab,
      selectedTag,
      debouncedQuery,
      showNotice,
    ]
  );

  const skipNext = useCallback(() => {
    if (queue.length === 0) return;
    if (nativePlaybackRef.current) {
      void requestNativePlayer('skipNextTrack').then((result) => {
        const state = result as { index?: number; skipped?: boolean };
        const nextIndex = Number(state.index);
        if (state.skipped && Number.isInteger(nextIndex) && nextIndex >= 0 && nextIndex < queue.length) {
          setCurrentIndex(nextIndex);
          setPositionSec(0);
          setDurationSec(queue[nextIndex].durationSeconds || 0);
        }
      }).catch(() => showNotice('Could not skip to the next song.'));
      return;
    }
    if (
      evergreenRadioRef.current &&
      hasMoreResults &&
      !isLoadingMore &&
      queue.length - currentIndex <= 3
    ) {
      void loadCatalog(true);
    }
    if (
      relatedRadioRef.current &&
      !isLoadingRelated &&
      currentTrack &&
      queue.length - currentIndex <= 2
    ) {
      void loadRelatedIntoQueue(
        currentTrack,
        queue,
        lastSearchSeedRef.current,
        currentIndex + 1 >= queue.length
      );
    }
    if (currentIndex + 1 < queue.length) {
      const nextIdx = currentIndex + 1;
      setCurrentIndex(nextIdx);
      void loadAndPlayAt(queue, nextIdx);
    } else if (evergreenRadioRef.current && queue.length > 0) {
      setCurrentIndex(0);
      void loadAndPlayAt(queue, 0);
    }
  }, [
    queue,
    currentIndex,
    currentTrack,
    loadAndPlayAt,
    loadRelatedIntoQueue,
    hasMoreResults,
    isLoadingMore,
    isLoadingRelated,
    loadCatalog,
  ]);

  useEffect(() => subscribeNativePlayerEvents((eventName, data) => {
    if (eventName === 'playbackState') {
      nativePlaybackRef.current = true;
      setIsPlaying(Boolean(data.isPlaying));
      setPositionSec(Math.max(0, Number(data.position || 0) / 1000));
      const nativeDuration = Math.max(0, Number(data.duration || 0) / 1000);
      if (nativeDuration > 0) setDurationSec(nativeDuration);
      setIsBuffering(false);
    } else if (eventName === 'trackChanged') {
      const nextIndex = queue.findIndex((item) => item.id === String(data.mediaId || ''));
      if (nextIndex >= 0) {
        setCurrentIndex(nextIndex);
        setPositionSec(0);
        setDurationSec(queue[nextIndex].durationSeconds || 0);
      }
    }
  }), [queue]);

  useEffect(() => {
    if (!currentTrack || window.parent === window) return;
    const pollNativeState = async () => {
      try {
        const state = await requestNativePlayer('getState') as {
          isPlaying?: boolean; position?: number; duration?: number; currentIndex?: number;
        };
        nativePlaybackRef.current = true;
        setIsPlaying(Boolean(state.isPlaying));
        setPositionSec(Math.max(0, Number(state.position || 0) / 1000));
        const nativeDuration = Math.max(0, Number(state.duration || 0) / 1000);
        if (nativeDuration > 0) setDurationSec(nativeDuration);
      } catch {
        // No native session in browser preview; keep the web audio path unchanged.
      }
    };
    void pollNativeState();
    const timer = window.setInterval(() => { void pollNativeState(); }, 1200);
    return () => window.clearInterval(timer);
  }, [currentTrack?.id]);

  const skipPrev = useCallback(() => {
    if (queue.length === 0) return;
    if (nativePlaybackRef.current) {
      if (positionSec > 3) {
        void requestNativePlayer('seekTo', { positionMs: 0 });
        setPositionSec(0);
        return;
      }
      void requestNativePlayer('skipPreviousTrack').then((result) => {
        const state = result as { index?: number; skipped?: boolean };
        const previousIndex = Number(state.index);
        if (Number.isInteger(previousIndex) && previousIndex >= 0 && previousIndex < queue.length) {
          setCurrentIndex(previousIndex);
          setPositionSec(0);
          setDurationSec(queue[previousIndex].durationSeconds || 0);
        }
      }).catch(() => showNotice('Could not skip to the previous song.'));
      return;
    }
    if (audioRef.current && audioRef.current.currentTime > 3) {
      audioRef.current.currentTime = 0;
      setPositionSec(0);
      return;
    }
    if (currentIndex > 0) {
      const prevIdx = currentIndex - 1;
      setCurrentIndex(prevIdx);
      void loadAndPlayAt(queue, prevIdx);
    }
  }, [queue, currentIndex, loadAndPlayAt, positionSec, showNotice]);

  const togglePlayPause = useCallback(() => {
    const audio = audioRef.current;
    if (!currentTrack) return;
    if (nativePlaybackRef.current) {
      const action = isPlaying ? 'pause' : 'resume';
      void requestNativePlayer(action).then(() => setIsPlaying(!isPlaying)).catch(() => {
        nativePlaybackRef.current = false;
        setIsPlaying(false);
        showNotice('Native background player disconnected. Please tap Play again.');
      });
      return;
    }
    if (!audio) return;
    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
    } else {
      void audio.play();
      setIsPlaying(true);
    }
  }, [currentTrack, isPlaying, showNotice]);

  const handleSeek = useCallback((value: number) => {
    const audio = audioRef.current;
    const dur = nativePlaybackRef.current ? durationSec : (Number.isFinite(audio?.duration) && (audio?.duration || 0) > 0 ? audio!.duration : durationSec);
    const clamped = dur > 0 ? Math.min(Math.max(0, value), dur) : Math.max(0, value);
    if (nativePlaybackRef.current) {
      void requestNativePlayer('seekTo', { positionMs: Math.round(clamped * 1000) });
      setPositionSec(clamped);
      syncMediaPlaybackPosition(isPlaying, clamped, dur);
      return;
    }
    if (audio) {
      audio.currentTime = clamped;
      setPositionSec(clamped);
      syncMediaPlaybackPosition(!audio.paused, clamped, dur);
    }
  }, [durationSec, isPlaying]);

  const handleStreamError = useCallback(() => {
    const active = currentTrack;
    if (!active) return;
    if (
      active.fallbackStreamUrl &&
      active.fallbackStreamUrl !== active.streamUrl &&
      !usedFallbackRef.current.has(active.id)
    ) {
      usedFallbackRef.current.add(active.id);
      showNotice(`Primary stream failed for "${active.title}". Trying fallback...`);
      void loadAndPlayAt(queue, currentIndex, active.fallbackStreamUrl);
      return;
    }
    setIsPlaying(false);
    setIsBuffering(false);
    showNotice(`Stream unavailable for "${active.title}".`);
    if (currentIndex + 1 < queue.length) {
      const nextIdx = currentIndex + 1;
      setCurrentIndex(nextIdx);
      void loadAndPlayAt(queue, nextIdx);
    }
  }, [currentTrack, queue, currentIndex, loadAndPlayAt, showNotice]);

  // Keep latest handlers in refs so background/lock-screen media buttons never hit stale closures.
  const mediaHandlersRef = useRef({
    play: () => {},
    pause: () => {},
    prev: () => {},
    next: () => {},
    seekTo: (_sec: number) => {},
    seekBy: (_delta: number) => {},
    stop: () => {},
  });
  const lastMediaPosSyncRef = useRef(0);

  mediaHandlersRef.current = {
    play: () => {
      const audio = audioRef.current;
      if (!currentTrack) return;
      if (nativePlaybackRef.current) {
        void requestNativePlayer('resume').then(() => setIsPlaying(true)).catch(() => {});
        return;
      }
      if (!audio) return;
      void audio.play();
      setIsPlaying(true);
      syncMediaPlaybackPosition(true, audio.currentTime || 0, audio.duration || durationSec || 0);
    },
    pause: () => {
      const audio = audioRef.current;
      if (nativePlaybackRef.current) {
        void requestNativePlayer('pause').then(() => setIsPlaying(false)).catch(() => {});
        return;
      }
      if (!audio) return;
      audio.pause();
      setIsPlaying(false);
      syncMediaPlaybackPosition(false, audio.currentTime || 0, audio.duration || durationSec || 0);
    },
    prev: () => skipPrev(),
    next: () => skipNext(),
    seekTo: (sec: number) => handleSeek(sec),
    seekBy: (delta: number) => {
      if (nativePlaybackRef.current) {
        handleSeek(positionSec + delta);
        return;
      }
      const audio = audioRef.current;
      if (!audio) return;
      handleSeek((audio.currentTime || 0) + delta);
    },
    stop: () => {
      const audio = audioRef.current;
      if (nativePlaybackRef.current) {
        void requestNativePlayer('pause').catch(() => {});
        void requestNativePlayer('seekTo', { positionMs: 0 }).catch(() => {});
      } else if (audio) {
        audio.pause();
        audio.currentTime = 0;
      }
      setIsPlaying(false);
      setPositionSec(0);
      syncMediaMetadata(null, false, 0, 0);
    },
  };

  // Register MediaSession + optional native Android foreground service action handlers once.
  useEffect(() => {
    return registerMediaSessionHandlers({
      onPlay: () => mediaHandlersRef.current.play(),
      onPause: () => mediaHandlersRef.current.pause(),
      onPrev: () => mediaHandlersRef.current.prev(),
      onNext: () => mediaHandlersRef.current.next(),
      onSeekTo: (sec) => mediaHandlersRef.current.seekTo(sec),
      onSeekBy: (delta) => mediaHandlersRef.current.seekBy(delta),
      onStop: () => mediaHandlersRef.current.stop(),
    });
  }, []);

  // Sync rich metadata, playbackState, and artwork to lock-screen / notification popup.
  useEffect(() => {
    const dur = durationSec > 0 ? durationSec : currentTrack?.durationSeconds || 0;
    syncMediaMetadata(currentTrack, isPlaying, positionSec, dur);
    if (currentTrack && dur > 0) {
      syncMediaPlaybackPosition(isPlaying, positionSec, dur);
    }
  }, [currentTrack, isPlaying]);

  const toggleFavorite = useCallback((track: Track) => {
    setFavorites((prev) => {
      const exists = prev.some((t) => trackIdentity(t) === trackIdentity(track));
      const next = exists
        ? prev.filter((t) => trackIdentity(t) !== trackIdentity(track))
        : [{ ...track, addedAtMs: Date.now() }, ...prev];
      saveFavorites(next);
      return next;
    });
  }, []);

  const handleToggleOfflineCache = useCallback(
    async (track: Track) => {
      if (downloadIds.has(trackIdentity(track))) {
        await deleteCachedTrack(track);
        setDownloads((prev) => {
          const next = prev.filter((t) => trackIdentity(t) !== trackIdentity(track));
          saveDownloadMeta(next);
          return next;
        });
        showNotice(`Removed "${track.title}" from offline cache.`);
        return;
      }
      setCachingId(trackIdentity(track));
      try {
        const saved = await cacheTrackOffline(track);
        setDownloads((prev) => {
          const next = [saved, ...prev.filter((t) => trackIdentity(t) !== trackIdentity(track))];
          saveDownloadMeta(next);
          return next;
        });
        showNotice(`Cached "${track.title}" (${formatBytes(saved.cachedSizeBytes)}) for offline play.`);
      } catch (err) {
        showNotice(err instanceof Error ? err.message : 'Offline download failed.');
      } finally {
        setCachingId(null);
      }
    },
    [downloadIds, showNotice]
  );

  const handleCreatePlaylist = (e: React.FormEvent) => {
    e.preventDefault();
    const name = newPlaylistName.trim();
    if (!name) return;
    const created: Playlist = {
      id: `pl-${Date.now()}`,
      name,
      createdAtMs: Date.now(),
      tracks: [],
    };
    const next = [created, ...playlists];
    setPlaylists(next);
    savePlaylists(next);
    setNewPlaylistName('');
    showNotice(`Created playlist "${name}".`);
  };

  const handleAddTrackToPlaylist = (playlistId: string, track: Track) => {
    setPlaylists((prev) => {
      const next = prev.map((pl) => {
        if (pl.id !== playlistId) return pl;
        if (pl.tracks.some((t) => trackIdentity(t) === trackIdentity(track))) return pl;
        return { ...pl, tracks: [track, ...pl.tracks] };
      });
      savePlaylists(next);
      return next;
    });
    setPlaylistModalTrack(null);
    showNotice(`Added "${track.title}" to playlist.`);
  };

  const activeList = activeTab === 'home' ? tracks : activeTab === 'favorites' ? favorites : downloads;
  const effectiveDuration = durationSec > 0 ? durationSec : currentTrack?.durationSeconds || 0;
  const progressPct = effectiveDuration > 0 ? Math.min(100, (positionSec / effectiveDuration) * 100) : 0;
  const bufferedPct = effectiveDuration > 0 ? Math.min(100, (bufferedSec / effectiveDuration) * 100) : 0;

  const isDark = theme === 'dark';

  const appSurface = (
    <div
      className={`flex flex-col ${
        phonePreview
          ? 'h-[812px] w-full max-w-[392px] rounded-[32px] border border-slate-300 dark:border-[#2a2a38] shadow-2xl overflow-hidden'
          : 'min-h-screen w-full'
      } ${isDark ? 'bg-[#0d0d12] text-[#f1f3f7]' : 'bg-[#f8fafc] text-[#0f172a]'}`}
    >
      {/* Hidden real HTML5 Audio Engine + Next-track Preloader */}
      <audio
        ref={audioRef}
        preload="auto"
        playsInline
        onTimeUpdate={(e) => {
          const cur = e.currentTarget.currentTime;
          setPositionSec(cur);
          const now = Date.now();
          if (now - lastMediaPosSyncRef.current >= 900) {
            lastMediaPosSyncRef.current = now;
            const dur =
              Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0
                ? e.currentTarget.duration
                : currentTrack?.durationSeconds || 0;
            syncMediaPlaybackPosition(!e.currentTarget.paused, cur, dur);
          }
        }}
        onDurationChange={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) {
            setDurationSec(d);
            syncMediaPlaybackPosition(!e.currentTarget.paused, e.currentTarget.currentTime || 0, d);
          }
        }}
        onProgress={(e) => {
          const b = e.currentTarget.buffered;
          if (b.length > 0) setBufferedSec(b.end(b.length - 1));
        }}
        onWaiting={() => setIsBuffering(true)}
        onPlaying={(e) => {
          setIsBuffering(false);
          setIsPlaying(true);
          const d =
            Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0
              ? e.currentTarget.duration
              : currentTrack?.durationSeconds || 0;
          syncMediaPlaybackPosition(true, e.currentTarget.currentTime || 0, d);
        }}
        onPause={(e) => {
          setIsPlaying(false);
          const d =
            Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0
              ? e.currentTarget.duration
              : currentTrack?.durationSeconds || 0;
          syncMediaPlaybackPosition(false, e.currentTarget.currentTime || 0, d);
        }}
        onEnded={skipNext}
        onError={handleStreamError}
      />
      <audio ref={preloadRef} preload="auto" playsInline className="hidden" />

      {/* Top Header (safe-area padded so it never overlaps Android status bar / notch) */}
      <header
        className={`sticky top-0 z-20 border-b ${phonePreview ? '' : 'pt-safe pl-safe pr-safe'} ${
          isDark
            ? 'bg-[#0d0d12]/95 border-[#20202b] backdrop-blur'
            : 'bg-[#f8fafc]/95 border-slate-200 backdrop-blur'
        }`}
      >
        <div
          className={`${
            phonePreview ? 'px-3' : 'max-w-[1280px] mx-auto px-4 sm:px-6'
          } h-14 flex items-center gap-2 sm:gap-3`}
        >
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="Open playlists and history"
            className="h-9 w-9 rounded-lg flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
          >
            <Menu className="h-5 w-5" />
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('home')}
            className="flex items-center gap-1 shrink-0 cursor-pointer"
          >
            <span className="text-xl sm:text-[22px] font-bold tracking-tight text-[#ff4d5a]">
              NiceStream
            </span>
            <Music className="h-3.5 w-3.5 text-[#ff4d5a] -mt-2" aria-hidden="true" />
          </button>

          <div className="flex-1" />

          {!phonePreview && (
            <nav className="hidden md:flex items-center gap-6 mr-3 text-sm font-medium">
              {(['home', 'favorites', 'downloads'] as TabId[]).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setActiveTab(tab)}
                  className={`pb-0.5 capitalize border-b-2 transition-colors cursor-pointer ${
                    activeTab === tab
                      ? 'border-[#ff4d5a] text-[#ff4d5a]'
                      : 'border-transparent text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                  }`}
                >
                  {tab === 'home' ? 'Discover' : tab}
                </button>
              ))}
            </nav>
          )}

          <button
            type="button"
            onClick={() => setPhonePreview((v) => !v)}
            aria-label={phonePreview ? 'Switch to full layout' : 'Preview mobile APK frame'}
            title={phonePreview ? 'Full Desktop View' : 'Mobile APK View'}
            className="hidden lg:flex h-9 w-9 rounded-lg items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
          >
            {phonePreview ? <Monitor className="h-[18px] w-[18px]" /> : <Smartphone className="h-[18px] w-[18px]" />}
          </button>

          <button
            type="button"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            aria-label="Toggle dark or light theme"
            className="h-9 w-9 rounded-lg flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
          >
            {isDark ? <Sun className="h-[18px] w-[18px]" /> : <Moon className="h-[18px] w-[18px]" />}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('favorites')}
            aria-label="Open favorites"
            className="h-9 w-9 rounded-lg flex items-center justify-center text-[#ff4d5a] hover:bg-[#ff4d5a]/10 transition-colors cursor-pointer"
          >
            <Heart className={`h-[18px] w-[18px] ${activeTab === 'favorites' ? 'fill-current' : ''}`} />
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main
        className={`flex-1 overflow-y-auto ${
          phonePreview
            ? 'px-3 pt-3 pb-4'
            : `max-w-[1280px] w-full mx-auto px-4 sm:px-6 pt-5 ${
                currentTrack
                  ? 'pb-[calc(12rem+env(safe-area-inset-bottom,0px))] md:pb-36'
                  : 'pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))] md:pb-12'
              } grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-8 items-start`
        }`}
      >
        <section className="min-w-0">
          {activeTab === 'home' && (
            <>
              {/* Search + category filters are one connected control */}
              <div className={`overflow-hidden rounded-xl border ${
                isDark ? 'border-[#292935] bg-[#16161f]' : 'border-slate-300 bg-white'
              }`}>
                <div className="relative">
                <Search className="h-4 w-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                <input
                  type="search"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      setDebouncedQuery(searchInput.trim());
                    }
                  }}
                  placeholder="Search Mehdi Hassan, Ghulam Ali, Qawwali, Bollywood..."
                  className={`w-full h-11 pl-10 pr-10 text-sm border-0 outline-none bg-transparent focus:ring-0 ${
                    isDark ? 'text-white placeholder:text-slate-500' : 'text-slate-900 placeholder:text-slate-400'
                  }`}
                />
                {searchInput && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchInput('');
                      setDebouncedQuery('');
                    }}
                    aria-label="Clear search"
                    className="h-7 w-7 absolute right-2 top-1/2 -translate-y-1/2 flex items-center justify-center rounded-md text-slate-400 hover:text-slate-200 cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
                </div>

                {/* Only the requested categories; visually attached to search */}
                <div className={`flex items-center gap-2 overflow-x-auto no-scrollbar border-t px-2.5 py-2 ${
                  isDark ? 'border-[#292935]' : 'border-slate-200'
                }`}>
                {DISCOVERY_TAGS.map((tag) => {
                  const active = selectedTag === tag;
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => {
                        setSelectedTag(tag);
                        if (tag === 'Younus AlGohar') {
                          setSelectedAudiusArtist(null);
                          setOfficialYounusVideoId(null);
                        } else if (selectedAudiusArtist?.id === 'nicestream:younus-algohar') {
                          setSelectedAudiusArtist(null);
                        }
                      }}
                      className={`px-3.5 py-1.5 text-xs font-medium rounded-lg border whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#ff4d5a] border-[#ff4d5a] text-white'
                          : isDark
                            ? 'bg-[#171720] border-[#2c2c38] text-slate-300 hover:border-slate-500'
                            : 'bg-white border-slate-200 text-slate-700 hover:border-slate-400'
                      }`}
                    >
                      {tag}
                    </button>
                  );
                })}
                </div>
                {selectedTag === 'Younus AlGohar' && !debouncedQuery && (
                  <div className={`border-t px-2.5 py-3 ${isDark ? 'border-[#292935]' : 'border-slate-200'}`}>
                    <button
                      type="button"
                      onClick={() => setSelectedAudiusArtist({ id: 'nicestream:younus-algohar', name: 'Younus AlGohar', handle: 'Younus AlGohar', followerCount: 0 })}
                      className={`flex w-full items-center gap-3 rounded-xl border p-3 text-left transition-colors ${isDark ? 'border-[#ff4d5a]/50 bg-[#211820] hover:bg-[#2a1d25]' : 'border-rose-200 bg-rose-50 hover:bg-rose-100'}`}
                      title="Open the single Younus AlGohar kalam folder"
                    >
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-[#ff4d5a]/15 text-[#ff4d5a]"><FolderOpen className="h-6 w-6" /></span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-xs font-bold">Younus AlGohar</span>
                        <span className="mt-0.5 block text-[10px] text-slate-500">One artist folder · official kalam and recordings</span>
                      </span>
                      <span className="text-[10px] font-semibold text-[#ff4d5a]">Open folder →</span>
                    </button>
                  </div>
                )}
                {selectedTag !== 'All' && selectedTag !== 'Younus AlGohar' && !debouncedQuery && categoryArtists.length > 0 && (
                  <div className={`border-t px-2.5 py-2 ${isDark ? 'border-[#292935]' : 'border-slate-200'}`}>
                    <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                      <Music className="h-3 w-3" /> Artists in {selectedTag}
                    </div>
                    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                      {categoryArtists.map(([artist, count]) => (
                        <button
                          key={artist}
                          type="button"
                          onClick={() => {
                            setSearchInput(artist);
                            setDebouncedQuery(artist);
                            setMetadataSearchQuery('');
                            setMetadataResult(null);
                            setMetadataError(null);
                          }}
                          className={`shrink-0 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors cursor-pointer ${isDark ? 'border-[#30303d] bg-[#1b1b25] text-slate-300 hover:border-[#ff4d5a] hover:text-white' : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-[#ff4d5a]'}`}
                          title={`Search songs by ${artist} in online music sources`}
                        >
                          {artist} <span className="ml-1 text-slate-500">{count}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {selectedTag !== 'All' && selectedTag !== 'Younus AlGohar' && !debouncedQuery && (
                  <div className={`border-t px-2.5 py-2 ${isDark ? 'border-[#292935]' : 'border-slate-200'}`}>
                    <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                      <Music className="h-3 w-3" /> Online Audius artists in {selectedTag}
                      {audiusArtistsLoading && <span className="normal-case font-normal">· finding artists…</span>}
                    </div>
                    {audiusArtistsError && audiusArtists.length === 0 ? (
                      <div role="status" className="text-[11px] text-amber-600 dark:text-amber-400">Audius artist search failed: {audiusArtistsError}</div>
                    ) : <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                      {audiusArtists.map((artist) => (
                        <button key={artist.id} type="button"
                          onClick={() => setSelectedAudiusArtist(artist)}
                          className={`shrink-0 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors cursor-pointer ${isDark ? 'border-[#30303d] bg-[#1b1b25] text-slate-300 hover:border-[#ff4d5a] hover:text-white' : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-[#ff4d5a]'}`}
                          title={artist.handle ? `@${artist.handle} · ${artist.followerCount.toLocaleString()} followers` : `Search songs by ${artist.name}`}>
                          {artist.name}
                        </button>
                      ))}
                      {['sufi', 'qawwali', 'urdu', 'gazal', 'ghazal'].includes(selectedTag.toLowerCase()) && !audiusArtists.some((artist) => /younus|yunus/i.test(artist.name + ' ' + artist.handle) && /gohar/i.test(artist.name + ' ' + artist.handle)) && (
                        <button type="button"
                          onClick={() => setSelectedAudiusArtist({ id: 'nicestream:younus-algohar', name: 'Younus AlGohar', handle: 'Younus AlGohar', followerCount: 0 })}
                          className={`shrink-0 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer ${isDark ? 'border-[#ff4d5a]/60 bg-[#281b22] text-white' : 'border-[#ff4d5a]/50 bg-rose-50 text-rose-700'}`}
                          title="Browse Younus AlGohar songs across Audius and Internet Archive">Younus AlGohar</button>
                      )}
                      {['gazal', 'ghazal', 'urdu', 'qawwali'].includes(selectedTag.toLowerCase()) && !audiusArtists.some((artist) => /attaullah|ataullah/i.test(artist.name)) && (
                        <button type="button"
                          onClick={() => {
                            setSearchInput('Attaullah Khan');
                            setDebouncedQuery('Attaullah Khan');
                            setMetadataSearchQuery('');
                            setMetadataResult(null);
                            setMetadataError(null);
                          }}
                          className={`shrink-0 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer ${isDark ? 'border-[#ff4d5a]/60 bg-[#281b22] text-white' : 'border-[#ff4d5a]/50 bg-rose-50 text-rose-700'}`}
                          title="Search Attaullah Khan songs across online music sources">Attaullah Khan</button>
                      )}
                    </div>}
                  </div>
                )}
                {selectedTag !== 'All' && selectedTag !== 'Younus AlGohar' && !debouncedQuery && categoryArchiveCollections.length > 0 && (
                  <div className={`border-t px-2.5 py-2 ${isDark ? 'border-[#292935]' : 'border-slate-200'}`}>
                    <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                      <FolderOpen className="h-3 w-3" /> Internet Archive folders in {selectedTag}
                    </div>
                    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                      {categoryArchiveCollections.map((collection) => (
                        <button
                          key={collection.identifier}
                          type="button"
                          onClick={() => setOpenFolderId(collection.identifier)}
                          className={`shrink-0 max-w-[220px] rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors cursor-pointer ${isDark ? 'border-[#30303d] bg-[#1b1b25] text-slate-300 hover:border-[#ff4d5a] hover:text-white' : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-[#ff4d5a]'}`}
                          title={`Browse MP3 files in ${collection.identifier}`}
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <FolderOpen className="h-3 w-3 shrink-0" />
                            <span className="truncate">{collection.title}</span>
                            <span className="text-slate-500">{collection.count}</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {selectedTag !== 'All' && !debouncedQuery && (
                  <div className={`border-t px-2.5 py-2 ${isDark ? 'border-[#292935]' : 'border-slate-200'}`}>
                    <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                      <ListMusic className="h-3 w-3" /> Audius playlists & albums in {selectedTag}
                      {audiusCollectionsLoading && <span className="normal-case font-normal">· searching…</span>}
                    </div>
                    {audiusCollections.length > 0 ? (
                      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                        {audiusCollections.map((collection) => (
                          <button
                            key={collection.id}
                            type="button"
                            onClick={() => setSelectedAudiusCollection(collection)}
                            className={`shrink-0 max-w-[230px] rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors cursor-pointer ${isDark ? 'border-[#30303d] bg-[#1b1b25] text-slate-300 hover:border-[#ff4d5a] hover:text-white' : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-[#ff4d5a]'}`}
                            title={`Browse ${collection.trackCount} tracks by ${collection.artist}`}
                          >
                            <span className="inline-flex items-center gap-1.5">
                              <ListMusic className="h-3 w-3 shrink-0" />
                              <span className="truncate">{collection.title}</span>
                              <span className="text-slate-500">{collection.trackCount}</span>
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : !audiusCollectionsLoading ? (
                      <div role="status" className="text-[11px] text-slate-500">
                        {audiusCollectionsError
                          ? `Audius playlist search failed: ${audiusCollectionsError}`
                          : 'No matching public Audius playlists found for this category.'}
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
              {metadataError && (
                <div role="status" className="mx-3 mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300">
                  Song identification: {metadataError}
                </div>
              )}
              {metadataResult?.candidates?.length ? (
                <div className="px-3 pt-2 text-[11px] text-emerald-700 dark:text-emerald-300">
                  Identified: {metadataResult.candidates.slice(0, 3).map((candidate) => `${candidate.title}${candidate.artist ? ` — ${candidate.artist}` : ''}`).join(' · ')}
                </div>
              ) : null}
              {metadataResult?.searchEntryPoint && (
                <iframe
                  title="Google Search suggestions"
                  srcDoc={metadataResult.searchEntryPoint}
                  sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
                  className="w-full min-h-[56px] border-0 bg-transparent"
                />
              )}
              {metadataResult?.webSearchQueries?.length ? (
                <div className="px-3 pb-2 text-[11px] text-slate-500">
                  <span className="mr-2">Google Search:</span>
                  {metadataResult.webSearchQueries.map((query) => (
                    <a
                      key={query}
                      href={`https://www.google.com/search?q=${encodeURIComponent(query)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mr-2 underline underline-offset-2 hover:text-[#ff4d5a]"
                    >
                      {query}
                    </a>
                  ))}
                </div>
              ) : null}
              {metadataResult?.sources?.length ? (
                <div className="px-3 pb-2 text-[11px] text-slate-500">
                  <span className="mr-2">Verified song details:</span>
                  {metadataResult.sources.map((source) => (
                    <a
                      key={source.url}
                      href={source.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mr-2 underline underline-offset-2 hover:text-[#ff4d5a]"
                    >
                      {source.title}
                    </a>
                  ))}
                </div>
              ) : null}
            </>
          )}

          {/* Section Heading */}
          <div className="mt-5 mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {activeTab === 'home' && <Flame className="h-5 w-5 text-[#ff4d5a] shrink-0" />}
              <h1 className="text-lg sm:text-xl font-bold tracking-tight truncate">
                {activeTab === 'home'
                  ? debouncedQuery
                    ? `Results for "${debouncedQuery}"`
                    : selectedTag === 'All'
                    ? 'Top Songs · All Categories'
                    : selectedTag === 'hits everygreen'
                      ? 'Evergreen Bollywood Hits'
                      : `Top Songs · ${selectedTag}`
                  : activeTab === 'favorites'
                    ? 'Favorites'
                    : 'Offline Downloads'}
              </h1>
            </div>
            {activeTab === 'home' && (
              <div className="flex items-center gap-1.5 shrink-0">
                {selectedTag === 'Evergreen' && !debouncedQuery && activeList.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      evergreenRadioRef.current = true;
                      playTrack(activeList[0], activeList, 'evergreen');
                      showNotice('Playing nonstop Evergreen Bollywood hits.');
                    }}
                    className="h-8 px-3 rounded-lg bg-[#ff4d5a] hover:bg-[#e53e4b] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    <span>Play All</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void loadCatalog(false)}
                  aria-label="Refresh tracks"
                  className="h-8 px-2.5 rounded-lg flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
                  <span className="hidden sm:inline">Refresh</span>
                </button>
              </div>
            )}
          </div>

          {/* Live multi-thread deep-scan progress */}
          {activeTab === 'home' && scanProgress && (
            <div
              className={`mb-3 px-3 py-2 rounded-lg border text-xs flex items-center gap-2 ${
                isDark
                  ? 'bg-[#16161f] border-[#292935] text-slate-300'
                  : 'bg-white border-slate-200 text-slate-600'
              }`}
            >
              <RefreshCw className="h-3.5 w-3.5 text-[#ff4d5a] animate-spin shrink-0" />
              <span className="truncate">{scanProgress}</span>
            </div>
          )}

          {/* Track List */}
          {activeTab === 'home' && isLoading ? (
            <div className="space-y-3 py-2">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div
                  key={idx}
                  className={`flex items-center gap-3 py-2.5 border-b ${
                    isDark ? 'border-[#1d1d27]' : 'border-slate-200/80'
                  }`}
                >
                  <div className="h-14 w-14 rounded-xl bg-slate-200 dark:bg-[#1e1e28] animate-pulse shrink-0" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3.5 w-44 rounded bg-slate-200 dark:bg-[#1e1e28] animate-pulse" />
                    <div className="h-3 w-32 rounded bg-slate-200 dark:bg-[#1e1e28] animate-pulse" />
                  </div>
                </div>
              ))}
            </div>
          ) : activeTab === 'home' && loadError && activeList.length === 0 ? (
            <div
              className={`rounded-xl border p-6 text-center ${
                isDark ? 'bg-[#16161f] border-[#292935]' : 'bg-white border-slate-200'
              }`}
            >
              <p className="text-sm text-slate-500 dark:text-slate-400">{loadError}</p>
              <button
                type="button"
                onClick={() => void loadCatalog(false)}
                className="mt-4 px-4 py-2 text-sm font-semibold rounded-lg bg-[#ff4d5a] text-white cursor-pointer"
              >
                Retry Search
              </button>
            </div>
          ) : activeList.length === 0 && activeTab === 'home' && collectionSearchResults.length > 0 ? (
            <div className="grid gap-2">
              {collectionSearchResults.map((folder) => (
                <button
                  key={folder.identifier}
                  type="button"
                  onClick={() => setOpenFolderId(folder.identifier)}
                  className={`flex w-full items-center gap-3 rounded-xl border px-3 py-3 text-left transition-colors ${isDark ? 'border-[#30303d] bg-[#181822] text-white hover:border-[#ff4d5a]' : 'border-slate-200 bg-white text-slate-900 hover:border-[#ff4d5a]'}`}
                  title={`Open ${folder.title}`}
                >
                  <FolderOpen className="h-5 w-5 shrink-0 text-[#ff4d5a]" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{folder.title}</span>
                    <span className="block truncate text-[11px] text-slate-500">{folder.creator} · Internet Archive</span>
                  </span>
                  <span className="text-[10px] text-slate-500">Open folder</span>
                </button>
              ))}
            </div>
          ) : activeList.length === 0 ? (
            <div
              className={`rounded-xl border p-8 text-center ${
                isDark ? 'bg-[#16161f] border-[#292935]' : 'bg-white border-slate-200'
              }`}
            >
              <p className="text-sm text-slate-500 dark:text-slate-400">
                {activeTab === 'home'
                  ? (selectedTag === 'Movie' || selectedTag === 'Album') && debouncedQuery ? `No matching ${selectedTag.toLowerCase()} folders found.` : 'No open tracks matched those pages. Try scanning deeper or searching "ghazal", "sufi", or "qawwali".'
                  : activeTab === 'favorites'
                    ? 'No favorite tracks yet. Tap the heart icon on any track to save it here.'
                    : 'No cached offline tracks yet. Tap the download icon on a track to save it locally.'}
              </p>
              {activeTab === 'home' && hasMoreResults && (
                <button
                  type="button"
                  disabled={isLoadingMore}
                  onClick={() => void loadCatalog(true)}
                  className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-[#ff4d5a] text-white disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${isLoadingMore ? 'animate-spin' : ''}`} />
                  {isLoadingMore ? 'Scanning next pages...' : 'Scan Next Pages'}
                </button>
              )}
            </div>
          ) : (
            <div className={`divide-y ${isDark ? 'divide-[#1f1f2a]' : 'divide-slate-200'}`}>
              {activeList.map((track) => {
                const active = currentTrack?.source === track.source && currentTrack?.id === track.id;
                const fav = favoriteIds.has(trackIdentity(track));
                const cached = downloadIds.has(trackIdentity(track));
                const rtlTitle = containsRtlText(track.title);
                return (
                  <div
                    key={`${track.source}:${track.id}`}
                    className={`flex items-center gap-3 py-3 transition-colors rounded-lg px-1.5 ${
                      active ? 'bg-[#ff4d5a]/5' : 'hover:bg-black/[0.02] dark:hover:bg-white/[0.02]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => playTrack(track, activeList)}
                      className="flex items-center gap-3 flex-1 min-w-0 text-left cursor-pointer"
                    >
                      <TrackArtwork url={track.artworkUrl} title={track.title} />
                      <div className="min-w-0 flex-1">
                        <p
                          dir={rtlTitle ? 'rtl' : 'ltr'}
                          className={`text-[15px] font-semibold leading-snug line-clamp-2 break-words ${
                            active ? 'text-[#ff4d5a]' : ''
                          }`}
                        >
                          {cleanTrackTitle(track.title)}
                        </p>
                      </div>
                    </button>



                    {!phonePreview && (
                      <>
                        <button
                          type="button"
                          onClick={() => toggleFavorite(track)}
                          aria-label={fav ? 'Remove from favorites' : 'Add to favorites'}
                          className={`hidden sm:flex h-8 w-8 rounded-full items-center justify-center cursor-pointer ${
                            fav
                              ? 'text-[#ff4d5a]'
                              : 'text-slate-400 hover:text-slate-700 dark:hover:text-white'
                          }`}
                        >
                          <Heart className={`h-4 w-4 ${fav ? 'fill-current' : ''}`} />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleOfflineCache(track)}
                          disabled={cachingId === trackIdentity(track)}
                          aria-label={cached ? 'Remove offline cache' : 'Cache offline'}
                          title={cached ? 'Remove offline copy' : 'Cache offline'}
                          className={`hidden md:flex h-8 w-8 rounded-full items-center justify-center cursor-pointer ${
                            cached
                              ? 'text-teal-500'
                              : 'text-slate-400 hover:text-slate-700 dark:hover:text-white'
                          }`}
                        >
                          {cachingId === track.id ? (
                            <RefreshCw className="h-4 w-4 animate-spin" />
                          ) : cached ? (
                            <Check className="h-4 w-4" />
                          ) : (
                            <Download className="h-4 w-4" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => setPlaylistModalTrack(track)}
                          aria-label="Add to playlist"
                          title="Add to playlist"
                          className="hidden md:flex h-8 w-8 rounded-full items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                        >
                          <Plus className="h-4 w-4" />
                        </button>
                      </>
                    )}

                    {track.source === 'archive' && track.archiveIdentifier && (
                      <button
                        type="button"
                        onClick={() => setOpenFolderId(track.archiveIdentifier!)}
                        aria-label={`Browse all songs in folder`}
                        title={
                          track.archiveFileCount && track.archiveFileCount > 1
                            ? `Open full folder (${track.archiveFileCount} MP3s)`
                            : 'Open Archive folder'
                        }
                        className={`h-8 px-2 rounded-lg border flex items-center gap-1 text-[10px] sm:text-[11px] font-semibold shrink-0 transition-colors cursor-pointer ${
                          isDark
                            ? 'border-[#2c2c38] text-slate-300 hover:border-[#ff4d5a] hover:text-[#ff4d5a]'
                            : 'border-slate-300 text-slate-600 hover:border-[#ff4d5a] hover:text-[#ff4d5a]'
                        }`}
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        {track.archiveFileCount && track.archiveFileCount > 1 && (
                          <span className="font-mono tabular-nums">{track.archiveFileCount}</span>
                        )}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => playTrack(track, activeList)}
                      aria-label={active && isPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
                      className={`h-9 w-9 rounded-full border flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#ff4d5a] border-[#ff4d5a] text-white'
                          : isDark
                            ? 'border-slate-600 text-slate-200 hover:border-[#ff4d5a] hover:text-[#ff4d5a]'
                            : 'border-slate-300 text-slate-700 hover:border-[#ff4d5a] hover:text-[#ff4d5a]'
                      }`}
                    >
                      {active && isPlaying ? (
                        <Pause className="h-4 w-4 fill-current" />
                      ) : (
                        <Play className="h-4 w-4 fill-current ml-0.5" />
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {activeTab === 'home' && !isLoading && activeList.length > 0 && hasMoreResults && (
            <div className="mt-5 flex justify-center">
              <button
                type="button"
                disabled={isLoadingMore}
                onClick={() => void loadCatalog(true)}
                className={`px-5 py-2.5 rounded-xl border text-xs sm:text-sm font-semibold inline-flex items-center gap-2 transition-colors disabled:opacity-60 cursor-pointer ${
                  isDark
                    ? 'bg-[#171720] border-[#2c2c38] text-slate-100 hover:border-[#ff4d5a] hover:text-[#ff4d5a]'
                    : 'bg-white border-slate-300 text-slate-800 hover:border-[#ff4d5a] hover:text-[#ff4d5a]'
                }`}
              >
                <RefreshCw className={`h-4 w-4 ${isLoadingMore ? 'animate-spin' : ''}`} />
                {isLoadingMore ? 'Scanning next pages...' : 'Scan Next Pages (Load More)'}
              </button>
            </div>
          )}
        </section>

        {/* Desktop Sticky Now Playing & Queue Panel */}
        {!phonePreview && (
          <aside className="hidden lg:flex flex-col sticky top-20 gap-5">
            <div
              className={`rounded-2xl border p-5 ${
                isDark ? 'bg-[#14141d] border-[#242432]' : 'bg-white border-slate-200'
              }`}
            >
              <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-4">
                Now Playing
              </h2>
              {currentTrack ? (
                <div className="flex flex-col items-center text-center">
                  <TrackArtwork url={currentTrack.artworkUrl} title={currentTrack.title} size="lg" />
                  <p
                    dir={containsRtlText(currentTrack.title) ? 'rtl' : 'ltr'}
                    className="mt-4 text-base font-bold leading-snug line-clamp-2"
                  >
                    {currentTrack.title}
                  </p>
                  <p
                    dir={containsRtlText(currentTrack.artist) ? 'rtl' : 'ltr'}
                    className="mt-1 text-xs text-slate-500 dark:text-slate-400 truncate max-w-full"
                  >
                    {currentTrack.artist} · {sourceLabel(currentTrack.source)} · {currentTrack.formatLabel}
                  </p>
                  {currentTrack.license && (
                    <p className="mt-1 text-[11px] text-slate-400 truncate max-w-full">
                      {currentTrack.license}
                    </p>
                  )}

                  <div className="mt-4 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => toggleFavorite(currentTrack)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg border flex items-center gap-1.5 cursor-pointer ${
                        favoriteIds.has(trackIdentity(currentTrack))
                          ? 'border-[#ff4d5a]/60 text-[#ff4d5a] bg-[#ff4d5a]/10'
                          : isDark
                            ? 'border-[#2c2c38] text-slate-300'
                            : 'border-slate-300 text-slate-700'
                      }`}
                    >
                      <Heart
                        className={`h-3.5 w-3.5 ${
                          favoriteIds.has(trackIdentity(currentTrack)) ? 'fill-current' : ''
                        }`}
                      />
                      {favoriteIds.has(trackIdentity(currentTrack)) ? 'Saved' : 'Favorite'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleOfflineCache(currentTrack)}
                      disabled={cachingId === trackIdentity(currentTrack)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg border flex items-center gap-1.5 cursor-pointer ${
                        downloadIds.has(trackIdentity(currentTrack))
                          ? 'border-teal-500/60 text-teal-500 bg-teal-500/10'
                          : isDark
                            ? 'border-[#2c2c38] text-slate-300'
                            : 'border-slate-300 text-slate-700'
                      }`}
                    >
                      <Download className="h-3.5 w-3.5" />
                      {downloadIds.has(trackIdentity(currentTrack)) ? 'Cached' : 'Cache'}
                    </button>
                  </div>
                </div>
              ) : (
                <p className="text-sm text-slate-500 dark:text-slate-400 py-8 text-center">
                  Select any track from Audius or Internet Archive to start smooth streaming.
                </p>
              )}
            </div>

            {queue.length > 0 && (
              <div
                className={`rounded-2xl border p-4 max-h-[300px] overflow-y-auto ${
                  isDark ? 'bg-[#14141d] border-[#242432]' : 'bg-white border-slate-200'
                }`}
              >
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    {radioMode === 'related'
                      ? `Up Next · Related (${queue.length})`
                      : radioMode === 'evergreen'
                        ? `Up Next · Evergreen (${queue.length})`
                        : `Up Next (${queue.length})`}
                  </h3>
                  {isLoadingRelated && (
                    <span className="text-[11px] text-[#ff4d5a] flex items-center gap-1">
                      <RefreshCw className="h-3 w-3 animate-spin" />
                      Finding...
                    </span>
                  )}
                </div>
                <div className="space-y-1">
                  {queue.slice(0, 12).map((item, idx) => (
                    <button
                      key={`${item.id}-${idx}`}
                      type="button"
                      onClick={() => {
                        setCurrentIndex(idx);
                        void loadAndPlayAt(queue, idx);
                      }}
                      className={`w-full flex items-center gap-2.5 p-2 rounded-lg text-left text-xs transition-colors cursor-pointer ${
                        idx === currentIndex
                          ? 'bg-[#ff4d5a]/10 text-[#ff4d5a] font-semibold'
                          : 'hover:bg-black/5 dark:hover:bg-white/5 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      <span className="truncate flex-1">{item.title}</span>
                      <span className="font-mono tabular-nums text-[11px] opacity-70">
                        {formatDuration(item.durationSeconds)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </aside>
        )}
      </main>

      {/* Docked Mini Player (floats cleanly above bottom nav + Android gesture bar) */}
      {currentTrack && (
        <div
          className={`${
            phonePreview
              ? 'px-2.5 pb-2'
              : 'fixed bottom-[calc(4rem+env(safe-area-inset-bottom,0px))] md:bottom-0 left-0 right-0 z-30 pl-safe pr-safe md:pb-safe'
          }`}
        >
          <div
            className={`${
              phonePreview ? '' : 'max-w-[1280px] mx-auto md:px-6 md:pb-3'
            }`}
          >
            <div
              className={`relative overflow-hidden border ${
                phonePreview ? 'rounded-2xl' : 'rounded-t-2xl md:rounded-2xl'
              } ${
                isDark
                  ? 'bg-[#171721]/95 border-[#2c2c38] backdrop-blur-md shadow-2xl'
                  : 'bg-white/95 border-slate-200 backdrop-blur-md shadow-xl'
              }`}
            >
              {/* Top thin seek progress bar */}
              <div className="relative h-[2.5px] w-full bg-slate-200/70 dark:bg-[#2a2a38]">
                <div
                  className="absolute inset-y-0 left-0 bg-slate-400/40"
                  style={{ width: `${bufferedPct}%` }}
                />
                <div
                  className="absolute inset-y-0 left-0 bg-[#ff4d5a] transition-all duration-150"
                  style={{ width: `${progressPct}%` }}
                />
              </div>

              <div className="px-3 py-2.5 flex items-center gap-3">
                <TrackArtwork url={currentTrack.artworkUrl} title={currentTrack.title} size="sm" />
                <div className="min-w-0 flex-1">
                  <p
                    dir={containsRtlText(currentTrack.title) ? 'rtl' : 'ltr'}
                    className="text-sm font-semibold truncate"
                  >
                    {cleanTrackTitle(currentTrack.title)}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    {currentTrack.artist}
                    {isBuffering ? ' · Buffering...' : ''}
                  </p>
                </div>

                <div className="flex items-center gap-1 sm:gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={skipPrev}
                    aria-label="Previous track"
                    className="h-8 w-8 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                  >
                    <SkipBack className="h-4 w-4 fill-current" />
                  </button>
                  <button
                    type="button"
                    onClick={togglePlayPause}
                    aria-label={isPlaying ? 'Pause' : 'Play'}
                    className="h-10 w-10 rounded-full bg-[#ff4d5a] text-white flex items-center justify-center hover:bg-[#e53e4b] transition-colors cursor-pointer"
                  >
                    {isPlaying ? (
                      <Pause className="h-5 w-5 fill-current" />
                    ) : (
                      <Play className="h-5 w-5 fill-current ml-0.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={skipNext}
                    aria-label="Next track"
                    className="h-8 w-8 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                  >
                    <SkipForward className="h-4 w-4 fill-current" />
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleFavorite(currentTrack)}
                    aria-label="Toggle favorite"
                    className={`flex h-8 w-8 rounded-full items-center justify-center cursor-pointer ${
                      favoriteIds.has(trackIdentity(currentTrack)) ? 'text-[#ff4d5a]' : 'text-slate-400'
                    }`}
                  >
                    <Heart
                      className={`h-4 w-4 ${favoriteIds.has(trackIdentity(currentTrack)) ? 'fill-current' : ''}`}
                    />
                  </button>
                </div>
              </div>

              <div className="px-3 pb-2.5 flex items-center gap-3">
                <input
                  type="range"
                  min={0}
                  max={effectiveDuration > 0 ? effectiveDuration : 1}
                  step={0.5}
                  value={Math.min(positionSec, effectiveDuration > 0 ? effectiveDuration : 1)}
                  onChange={(e) => handleSeek(Number(e.target.value))}
                  aria-label="Seek audio position"
                  className="flex-1 h-1.5 accent-[#ff4d5a] cursor-pointer"
                />
                <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                  {formatDuration(positionSec)} / {formatDuration(effectiveDuration)}
                </span>

                {!phonePreview && (
                  <div className="hidden md:flex items-center gap-1.5 ml-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setMuted((m) => !m)}
                      aria-label={muted ? 'Unmute' : 'Mute'}
                      className="text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                    >
                      {muted || volume === 0 ? (
                        <VolumeX className="h-4 w-4" />
                      ) : (
                        <Volume2 className="h-4 w-4" />
                      )}
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.02}
                      value={muted ? 0 : volume}
                      onChange={(e) => {
                        setMuted(false);
                        setVolume(Number(e.target.value));
                      }}
                      aria-label="Volume"
                      className="w-20 h-1.5 accent-[#ff4d5a] cursor-pointer"
                    />
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Bottom Navigation (Mobile or Phone Preview; respects Android gesture/nav bar inset) */}
      <nav
        className={`${
          phonePreview
            ? 'flex h-16'
            : 'flex md:hidden fixed bottom-0 left-0 right-0 z-30 min-h-16 pt-1 pb-safe-nav pl-safe pr-safe'
        } border-t items-center justify-around px-2 ${
          isDark
            ? 'bg-[#0e0e14]/98 border-[#20202b] backdrop-blur'
            : 'bg-white/98 border-slate-200 backdrop-blur'
        }`}
      >
        {(
          [
            { id: 'home', label: 'Home', Icon: Home },
            { id: 'favorites', label: 'Favorites', Icon: Heart },
            { id: 'downloads', label: 'Downloads', Icon: Download },
          ] as const
        ).map(({ id, label, Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`flex flex-col items-center justify-center gap-1 min-w-[72px] py-1.5 text-[11px] font-medium cursor-pointer ${
                active ? 'text-[#ff4d5a]' : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <Icon className={`h-5 w-5 ${active && id === 'favorites' ? 'fill-current' : ''}`} />
              <span>{label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );

  return (
    <div
      className={
        phonePreview
          ? `min-h-screen w-full flex flex-col items-center justify-center p-6 ${
              isDark ? 'bg-[#07070a]' : 'bg-slate-200'
            }`
          : ''
      }
    >
      {appSurface}

      {/* Toast Notice */}
      {notice && (
        <div
          role="status"
          className="fixed top-[calc(4.25rem+env(safe-area-inset-top,0px))] left-1/2 -translate-x-1/2 z-50 px-4 py-2 text-xs font-medium rounded-lg bg-[#1c1c26] text-white border border-white/10 shadow-lg max-w-[90vw] text-center"
        >
          {notice}
        </div>
      )}

      {/* Playlists & History Drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex">
          <button
            type="button"
            aria-label="Close drawer"
            onClick={() => setDrawerOpen(false)}
            className="flex-1 bg-black/50 backdrop-blur-[1px]"
          />
          <div
            className={`w-[320px] max-w-[85vw] h-full overflow-y-auto border-l px-5 pt-safe-header pb-safe-nav flex flex-col gap-6 ${
              isDark ? 'bg-[#12121a] border-[#262632] text-white' : 'bg-white border-slate-200 text-slate-900'
            }`}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-bold text-base">
                <ListMusic className="h-5 w-5 text-[#ff4d5a]" />
                <span>Library</span>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="h-8 w-8 rounded-lg flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div>
              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2">
                Playlists
              </h3>
              <form onSubmit={handleCreatePlaylist} className="flex gap-2 mb-3">
                <input
                  value={newPlaylistName}
                  onChange={(e) => setNewPlaylistName(e.target.value)}
                  placeholder="New playlist name..."
                  className={`flex-1 h-9 px-3 text-xs rounded-lg border outline-none ${
                    isDark
                      ? 'bg-[#191924] border-[#2d2d3a] text-white'
                      : 'bg-slate-50 border-slate-300 text-slate-900'
                  }`}
                />
                <button
                  type="submit"
                  className="h-9 px-3 rounded-lg bg-[#ff4d5a] text-white text-xs font-semibold cursor-pointer"
                >
                  Add
                </button>
              </form>
              {playlists.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">No playlists yet.</p>
              ) : (
                <div className="space-y-1.5">
                  {playlists.map((pl) => (
                    <div
                      key={pl.id}
                      className={`flex items-center justify-between rounded-lg border px-3 py-2 ${
                        isDark ? 'border-[#262632] bg-[#181822]' : 'border-slate-200 bg-slate-50'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (pl.tracks.length > 0) {
                            playTrack(pl.tracks[0], pl.tracks, 'default');
                            setDrawerOpen(false);
                          }
                        }}
                        className="text-left min-w-0 flex-1 cursor-pointer"
                      >
                        <p className="text-xs font-semibold truncate">{pl.name}</p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {pl.tracks.length} track(s)
                        </p>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const next = playlists.filter((x) => x.id !== pl.id);
                          setPlaylists(next);
                          savePlaylists(next);
                        }}
                        aria-label={`Delete ${pl.name}`}
                        className="text-slate-400 hover:text-red-500 p-1 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <History className="h-3.5 w-3.5" />
                  Recently Played
                </h3>
                {history.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setHistory([]);
                      saveHistory([]);
                    }}
                    className="text-[11px] text-[#ff4d5a] hover:underline cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
              {history.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">Nothing played yet.</p>
              ) : (
                <div className="space-y-1">
                  {history.slice(0, 12).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        playTrack(t, history, 'default');
                        setDrawerOpen(false);
                      }}
                      className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-medium truncate">{t.title}</p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {t.artist} · {qualityBadge(t.quality, t.bitrateKbps)}
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="mt-auto pt-4 border-t border-slate-200 dark:border-[#262632] space-y-3">
              <a
                href="https://github.com/Md-Meraj-Hasan/Nice-Stream/archive/refs/heads/main.zip"
                download="NiceStream-Updated.zip"
                className="w-full h-9 px-3 rounded-lg bg-[#ff4d5a] hover:bg-[#e53e4b] text-white text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Download Source ZIP</span>
              </a>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                Ad-free open audio powered by Audius &amp; Internet Archive. No Google scraping or trackers.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Add-to-Playlist Modal */}
      {playlistModalTrack && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60">
          <div
            className={`w-full max-w-xs rounded-2xl border p-5 ${
              isDark ? 'bg-[#16161f] border-[#2c2c38] text-white' : 'bg-white border-slate-200 text-slate-900'
            }`}
          >
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-bold">Add to Playlist</h3>
              <button
                type="button"
                onClick={() => setPlaylistModalTrack(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate mb-3">
              {playlistModalTrack.title}
            </p>
            {playlists.length === 0 ? (
              <p className="text-xs text-slate-400">
                Open the menu drawer to create your first playlist.
              </p>
            ) : (
              <div className="space-y-1.5">
                {playlists.map((pl) => (
                  <button
                    key={pl.id}
                    type="button"
                    onClick={() => handleAddTrackToPlaylist(pl.id, playlistModalTrack)}
                    className={`w-full px-3 py-2 rounded-lg text-left text-xs font-medium border cursor-pointer ${
                      isDark
                        ? 'border-[#2c2c38] hover:border-[#ff4d5a]'
                        : 'border-slate-200 hover:border-[#ff4d5a]'
                    }`}
                  >
                    {pl.name} · {pl.tracks.length} tracks
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
      {selectedAudiusArtist && (
        <section className="mt-3 w-full min-w-0">
          <div className={`flex w-full min-w-0 flex-col overflow-hidden rounded-2xl border ${isDark ? 'border-[#30303d] bg-[#15151e] text-white' : 'border-slate-200 bg-white text-slate-900'}`}>
            <div className="flex items-center justify-between gap-3 border-b border-slate-500/20 px-4 py-3">
              <div className="min-w-0">
                <h3 className="truncate text-sm font-bold">{selectedAudiusArtist.name}</h3>
                <p className="truncate text-[11px] text-slate-500">Artist songs · Audius + Internet Archive · {audiusArtistTracks.length} loaded</p>
              </div>
              <button type="button" onClick={() => setSelectedAudiusArtist(null)} className="rounded-lg p-2 text-slate-400 hover:text-current" aria-label="Close artist songs"><X className="h-4 w-4" /></button>
            </div>
            <div className="max-h-[65vh] min-h-0 overflow-y-auto p-2">
              {selectedAudiusArtist.id === 'nicestream:younus-algohar' && (
                <div className="mb-3 rounded-xl border border-[#ff4d5a]/30 p-3">
                  <div className="mb-2 text-[11px] font-semibold text-[#ff4d5a]">Verified official kalam · ALRA TV / Younus AlGohar</div>
                  <div className="space-y-1">
                    {YOUNUS_OFFICIAL_KALAM.map((item) => (
                      <div key={item.title} className="flex items-center gap-2 rounded-lg px-2 py-2 hover:bg-slate-500/10">
                        <span className="min-w-0 flex-1 truncate text-xs font-semibold">{item.title}</span>
                        {item.videoId && (
                          <button type="button" onClick={() => setOfficialYounusVideoId(item.videoId)} className="shrink-0 rounded-md bg-[#ff4d5a] px-2.5 py-1 text-[10px] font-semibold text-white">Play video</button>
                        )}
                        <a href={item.appleUrl} target="_blank" rel="noopener noreferrer" className="shrink-0 rounded-md border border-slate-500/30 px-2.5 py-1 text-[10px] font-semibold">Apple Music</a>
                      </div>
                    ))}
                  </div>
                  {officialYounusVideoId && (
                    <div className="mt-3 overflow-hidden rounded-xl bg-black">
                      <div className="flex items-center justify-between px-2 py-1.5 text-[10px] text-white">
                        <span>Official ALRA TV video</span>
                        <button type="button" onClick={() => setOfficialYounusVideoId(null)} className="px-2 py-1">Close</button>
                      </div>
                      <div className="aspect-video w-full">
                        <iframe title="Younus AlGohar official kalam" src={`https://www.youtube-nocookie.com/embed/${officialYounusVideoId}?autoplay=1&playsinline=1`} allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowFullScreen className="h-full w-full border-0" />
                      </div>
                    </div>
                  )}
                </div>
              )}
              {audiusArtistLoading ? (
                <div className="p-5 text-center text-xs text-slate-500">Loading artist songs…</div>
              ) : audiusArtistTracks.length ? (
                <>
                  {audiusArtistTracks.map((track, index) => (
                    <button key={`${track.source}:${track.id}`} type="button" onClick={() => playTrack(track, audiusArtistTracks, 'default')} className={`flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-slate-500/10 ${currentTrack?.source === track.source && currentTrack?.id === track.id ? 'text-[#ff4d5a]' : ''}`}>
                      <span className="w-5 shrink-0 text-center text-[10px] text-slate-500">{index + 1}</span>
                      <TrackArtwork url={track.artworkUrl} title={track.title} size="sm" />
                      <span className="min-w-0 flex-1"><span className="block truncate text-xs font-semibold">{track.title}</span><span className="block truncate text-[10px] text-slate-500">{track.artist}</span></span>
                      {currentTrack?.source === track.source && currentTrack?.id === track.id && isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                    </button>
                  ))}
                  {audiusArtistError && <div className="mx-2 my-2 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-600">{audiusArtistError}</div>}
                </>
              ) : (
                <div className="p-5 text-center text-xs text-amber-500">{audiusArtistError || 'No playable tracks were returned by either online artist catalogue.'}</div>
              )}
              {archiveArtistPages.some((page) => page.hasMore) && !audiusArtistLoading && (
                <button
                  type="button"
                  disabled={archiveArtistLoadingMore}
                  onClick={async () => {
                    if (archiveArtistLoadingMore) return;
                    const artistId = selectedAudiusArtist?.id;
                    if (!artistId) return;
                    const pendingPages = archiveArtistPages.filter((page) => page.hasMore);
                    if (!pendingPages.length) return;
                    setArchiveArtistLoadingMore(true);
                    try {
                      const results = await Promise.allSettled(pendingPages.map((page) => searchArchiveTracksDeep(page.query, undefined, { startPage: page.nextPage, maxAutoPages: 3, targetMinMatches: 12, rowsPerPage: 24 })));
                      if (selectedAudiusArtistRef.current?.id !== artistId) return;
                      const additions: Track[] = [];
                      const seen = new Set(audiusArtistTracks.map(artistCatalogueDuplicateKey));
                      results.forEach((result) => {
                        if (result.status !== 'fulfilled') return;
                        for (const track of result.value.tracks) {
                          const key = artistCatalogueDuplicateKey(track);
                          if (seen.has(key)) continue;
                          seen.add(key);
                          additions.push(track);
                        }
                      });
                      if (additions.length) setAudiusArtistTracks((previous) => [...previous, ...additions]);
                      if (results.some((result) => result.status === 'fulfilled')) setAudiusArtistError(null);
                      setArchiveArtistPages((previous) => previous.map((page) => {
                        const index = pendingPages.findIndex((item) => item.query === page.query);
                        const result = index >= 0 ? results[index] : null;
                        return result?.status === 'fulfilled' ? { ...page, nextPage: result.value.nextPage, hasMore: result.value.hasMore } : page;
                      }));
                      if (!additions.length && results.every((result) => result.status === 'rejected')) setAudiusArtistError('Internet Archive could not load more songs. Try again.');
                    } catch (error) {
                      setAudiusArtistError(error instanceof Error ? error.message : 'Unable to load more Archive songs.');
                    } finally {
                      if (selectedAudiusArtistRef.current?.id === artistId) {
                        setArchiveArtistLoadingMore(false);
                      }
                    }
                  }}
                  className="my-2 w-full rounded-xl border border-slate-500/30 px-3 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  {archiveArtistLoadingMore ? 'Loading more Archive songs…' : 'Load more Internet Archive songs'}
                </button>
              )}
              {audiusArtistHasMore && !audiusArtistLoading && (
                <button
                  type="button"
                  disabled={audiusArtistLoadingMore}
                  onClick={async () => {
                    if (!selectedAudiusArtist || audiusArtistLoadingMore) return;
                    setAudiusArtistLoadingMore(true);
                    try {
                      const requestedArtistId = selectedAudiusArtist.id;
                      const nextOffset = audiusArtistNextOffset;
                      const isYounusAlGohar = requestedArtistId === 'nicestream:younus-algohar';
                      const morePage = isYounusAlGohar
                        ? await searchAudiusTracksDeep('Younus AlGohar', undefined, {
                            startOffset: nextOffset,
                            maxAutoPages: 3,
                            targetMinMatches: 12,
                            limit: 24,
                            additionalQueries: ['Yunus Al Gohar', 'Younus Al Gohar', 'Younus Gohar'],
                          })
                        : await fetchAudiusArtistTracksPage(requestedArtistId, undefined, nextOffset);
                      if (selectedAudiusArtistRef.current?.id !== requestedArtistId) return;
                      setAudiusArtistError(null);
                      setAudiusArtistTracks((previous) => {
                        const seen = new Set(previous.map(artistCatalogueDuplicateKey));
                        const additions = morePage.tracks.filter((track) => {
                          const key = artistCatalogueDuplicateKey(track);
                          if (seen.has(key)) return false;
                          seen.add(key);
                          return true;
                        });
                        return [...previous, ...additions];
                      });
                      setAudiusArtistNextOffset('nextOffset' in morePage ? morePage.nextOffset : nextOffset + 100);
                      setAudiusArtistHasMore(morePage.hasMore);
                    } catch (error) {
                      setAudiusArtistError(error instanceof Error ? error.message : 'Unable to load more artist songs.');
                    } finally {
                      if (selectedAudiusArtistRef.current?.id === selectedAudiusArtist.id) {
                        setAudiusArtistLoadingMore(false);
                      }
                    }
                  }}
                  className="my-2 w-full rounded-xl border border-slate-500/30 px-3 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  {audiusArtistLoadingMore ? 'Loading more songs…' : 'Load more Audius songs'}
                </button>
              )}
            </div>
          </div>
        </section>
      )}

      {selectedAudiusCollection && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3">
          <div className={`flex max-h-[86vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border ${isDark ? 'border-[#30303d] bg-[#15151e] text-white' : 'border-slate-200 bg-white text-slate-900'}`}>
            <div className="flex items-center justify-between gap-3 border-b border-slate-500/20 px-4 py-3">
              <div className="min-w-0">
                <h3 className="truncate text-sm font-bold">{selectedAudiusCollection.title}</h3>
                <p className="truncate text-[11px] text-slate-500">{selectedAudiusCollection.artist} · {selectedAudiusCollection.trackCount} tracks · Audius</p>
              </div>
              <button type="button" onClick={() => setSelectedAudiusCollection(null)} className="rounded-lg p-2 text-slate-400 hover:text-current" aria-label="Close Audius playlist">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {audiusCollectionLoading ? (
                <div className="p-5 text-center text-xs text-slate-500">Loading playlist songs…</div>
              ) : audiusCollectionError ? (
                <div className="p-5 text-center text-xs text-amber-500">{audiusCollectionError}</div>
              ) : audiusCollectionTracks.length ? (
                audiusCollectionTracks.map((track, index) => (
                  <button
                    key={`${track.source}:${track.id}`}
                    type="button"
                    onClick={() => playTrack(track, audiusCollectionTracks, 'default')}
                    className={`flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-slate-500/10 ${currentTrack?.source === track.source && currentTrack?.id === track.id ? 'text-[#ff4d5a]' : ''}`}
                  >
                    <span className="w-5 shrink-0 text-center text-[10px] text-slate-500">{index + 1}</span>
                    <TrackArtwork url={track.artworkUrl} title={track.title} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-semibold">{track.title}</span>
                      <span className="block truncate text-[10px] text-slate-500">{track.artist}</span>
                    </span>
                    {currentTrack?.source === track.source && currentTrack?.source === track.source && currentTrack?.id === track.id && isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                  </button>
                ))
              ) : (
                <div className="p-5 text-center text-xs text-slate-500">This playlist has no playable tracks available.</div>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Archive Full Folder Browser Modal */}
      {openFolderId && (
        <ArchiveFolderModal
          identifier={openFolderId}
          isDark={isDark}
          currentTrackId={currentTrack?.id}
          isPlaying={isPlaying}
          onPlayTrack={(track, folderQueue) => playTrack(track, folderQueue, 'default')}
          onShuffleTracks={(folderQueue, enabled) => {
            const nextQueue = [...folderQueue];
            if (enabled) {
              for (let i = nextQueue.length - 1; i > 0; i -= 1) {
                const j = Math.floor(Math.random() * (i + 1));
                [nextQueue[i], nextQueue[j]] = [nextQueue[j], nextQueue[i]];
              }
            }
            if (nextQueue.length > 0) {
              const activeIndex = currentTrack
                ? nextQueue.findIndex((item) => trackIdentity(item) === trackIdentity(currentTrack))
                : -1;
              const startIndex = activeIndex >= 0 ? activeIndex : 0;
              relatedAbortRef.current?.abort();
              evergreenRadioRef.current = false;
              relatedRadioRef.current = false;
              setRadioMode('default');
              setQueue(nextQueue);
              setCurrentIndex(startIndex);
              void loadAndPlayAt(nextQueue, startIndex);
              showNotice(enabled
                ? `Shuffle ON · ${nextQueue.length} songs in this folder.`
                : `Shuffle OFF · Original folder order restored.`);
            }
          }}
          onClose={() => setOpenFolderId(null)}
        />
      )}
    </div>
  );
}
