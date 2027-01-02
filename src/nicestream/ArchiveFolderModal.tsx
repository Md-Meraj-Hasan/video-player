import React, { useEffect, useState } from 'react';
import { FolderOpen, Pause, Play, RefreshCw, Search, Shuffle, X } from 'lucide-react';
import { fetchArchiveFolderTracks } from './archiveClient';
import { filterAndRankInWorker } from './searchWorkerPool';
import {
  containsRtlText,
  formatDuration,
  qualityBadge,
  Track,
} from './types';

interface ArchiveFolderModalProps {
  identifier: string;
  isDark: boolean;
  currentTrackId?: string;
  isPlaying: boolean;
  onPlayTrack: (track: Track, folderQueue: Track[]) => void;
  onShuffleTracks: (folderQueue: Track[], enabled: boolean) => void;
  onClose: () => void;
}

export default function ArchiveFolderModal({
  identifier,
  isDark,
  currentTrackId,
  isPlaying,
  onPlayTrack,
  onShuffleTracks,
  onClose,
}: ArchiveFolderModalProps) {
  const [title, setTitle] = useState(identifier);
  const [artist, setArtist] = useState('Archival Collection');
  const [tracks, setTracks] = useState<Track[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filterQuery, setFilterQuery] = useState('');
  const [shuffleEnabled, setShuffleEnabled] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    fetchArchiveFolderTracks(identifier, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setTitle(res.title);
        setArtist(res.artist);
        setTracks(res.tracks);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Failed to load folder.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [identifier]);

  const [visibleTracks, setVisibleTracks] = useState<Track[]>([]);

  useEffect(() => {
    const q = filterQuery.trim();
    if (!q) {
      setVisibleTracks(tracks);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void filterAndRankInWorker(tracks, q, controller.signal)
        .then((ranked) => {
          if (!controller.signal.aborted) setVisibleTracks(ranked);
        })
        .catch(() => {
          // Ignore aborted worker searches.
        });
    }, 80);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [tracks, filterQuery]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center px-3 sm:px-6 bg-black/65 backdrop-blur-[1px]"
      style={{
        paddingTop: 'max(0.75rem, env(safe-area-inset-top, 0px))',
        paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom, 0px))',
      }}
    >
      <div
        className={`w-full max-w-2xl max-h-full rounded-2xl border flex flex-col overflow-hidden shadow-2xl ${
          isDark ? 'bg-[#12121a] border-[#292938] text-white' : 'bg-white border-slate-200 text-slate-900'
        }`}
      >
        {/* Header */}
        <div
          className={`px-4 py-3.5 border-b flex items-center gap-3 ${
            isDark ? 'border-[#232330]' : 'border-slate-200'
          }`}
        >
          <FolderOpen className="h-5 w-5 text-[#ff4d5a] shrink-0" />
          <div className="min-w-0 flex-1">
            <h2 className="text-sm sm:text-base font-bold truncate">{title}</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              {artist} · {loading ? 'Loading all MP3 files...' : `${tracks.length} MP3 file(s)`}
            </p>
          </div>
          {!loading && visibleTracks.length > 1 && (
            <button
              type="button"
              onClick={() => {
                const nextEnabled = !shuffleEnabled;
                setShuffleEnabled(nextEnabled);
                onShuffleTracks(visibleTracks, nextEnabled);
              }}
              aria-pressed={shuffleEnabled}
              aria-label={shuffleEnabled ? 'Turn folder shuffle off' : 'Turn folder shuffle on'}
              title={shuffleEnabled ? 'Turn shuffle off' : 'Turn shuffle on'}
              className={`h-8 px-3 rounded-lg flex items-center gap-1.5 text-xs font-semibold ${shuffleEnabled ? 'bg-[#ff4d5a] text-white' : 'bg-[#ff4d5a]/15 text-[#ff4d5a] hover:bg-[#ff4d5a]/25'}`}
            >
              <Shuffle className="h-4 w-4" />
              <span>Shuffle {shuffleEnabled ? 'On' : 'Off'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close folder"
            className="h-8 w-8 rounded-lg flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* In-folder instant search */}
        {!loading && tracks.length > 0 && (
          <div className={`px-4 py-2.5 border-b ${isDark ? 'border-[#1f1f2b]' : 'border-slate-200'}`}>
            <div className="relative">
              <Search className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              <input
                type="search"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                placeholder={`Filter inside ${tracks.length} MP3 songs...`}
                className={`w-full h-9 pl-9 pr-8 text-xs sm:text-sm rounded-lg border outline-none ${
                  isDark
                    ? 'bg-[#181822] border-[#2d2d3a] text-white placeholder:text-slate-500 focus:border-[#ff4d5a]'
                    : 'bg-slate-50 border-slate-300 text-slate-900 placeholder:text-slate-400 focus:border-[#ff4d5a]'
                }`}
              />
              {filterQuery && (
                <button
                  type="button"
                  onClick={() => setFilterQuery('')}
                  aria-label="Clear folder filter"
                  className="h-6 w-6 absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center justify-center text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-3 py-2">
          {loading ? (
            <div className="py-14 flex flex-col items-center justify-center gap-2 text-slate-500 dark:text-slate-400">
              <RefreshCw className="h-6 w-6 animate-spin text-[#ff4d5a]" />
              <p className="text-xs">Fetching every MP3 inside Archive folder...</p>
            </div>
          ) : error ? (
            <div className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">{error}</div>
          ) : visibleTracks.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">
              No MP3 songs matched "{filterQuery}" in this folder.
            </div>
          ) : (
            <div className={`divide-y ${isDark ? 'divide-[#1e1e29]' : 'divide-slate-200'}`}>
              {visibleTracks.map((track, idx) => {
                const active = currentTrackId === track.id;
                return (
                  <button
                    key={track.id}
                    type="button"
                    onClick={() => onPlayTrack(track, visibleTracks)}
                    className={`w-full flex items-center gap-2.5 py-2.5 px-2 rounded-lg text-left transition-colors cursor-pointer ${
                      active ? 'bg-[#ff4d5a]/10' : 'hover:bg-black/[0.03] dark:hover:bg-white/[0.04]'
                    }`}
                  >
                    <span className="w-7 text-[11px] font-mono tabular-nums text-slate-400 shrink-0 text-right">
                      {idx + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p
                        dir={containsRtlText(track.title) ? 'rtl' : 'ltr'}
                        className={`text-xs sm:text-sm font-medium truncate ${
                          active ? 'text-[#ff4d5a]' : ''
                        }`}
                      >
                        {track.title}
                      </p>
                    </div>
                    <span className="hidden sm:inline-flex px-1.5 py-0.5 text-[10px] font-mono font-semibold rounded border border-[#ff4d5a]/40 text-[#ff4d5a] shrink-0">
                      {qualityBadge(track.quality, track.bitrateKbps)}
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 w-10 text-right shrink-0">
                      {formatDuration(track.durationSeconds)}
                    </span>
                    <span
                      className={`h-7 w-7 rounded-full flex items-center justify-center shrink-0 ${
                        active ? 'bg-[#ff4d5a] text-white' : 'text-slate-400'
                      }`}
                    >
                      {active && isPlaying ? (
                        <Pause className="h-3.5 w-3.5 fill-current" />
                      ) : (
                        <Play className="h-3.5 w-3.5 fill-current ml-0.5" />
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
