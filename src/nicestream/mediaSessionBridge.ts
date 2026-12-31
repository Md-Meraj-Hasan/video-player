import { qualityBadge, sourceLabel, Track } from './types';

interface NativeAudioBridge {
  updateMetadata?: (payload: {
    title: string;
    artist: string;
    album: string;
    artworkUrl?: string;
    durationMs: number;
    positionMs: number;
    isPlaying: boolean;
  }) => Promise<void>;
  setPlaybackState?: (payload: {
    isPlaying: boolean;
    positionMs: number;
    durationMs: number;
  }) => Promise<void>;
  stopService?: () => Promise<void>;
  addListener?: (
    eventName: 'mediaAction',
    callback: (data: { action: string; seekMs?: number }) => void
  ) => Promise<{ remove: () => Promise<void> }>;
}

function getNativeBridge(): NativeAudioBridge | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    Capacitor?: { Plugins?: { NiceStreamAudio?: NativeAudioBridge } };
  };
  return win.Capacitor?.Plugins?.NiceStreamAudio ?? null;
}

export function syncMediaMetadata(
  track: Track | null,
  isPlaying: boolean,
  positionSec: number,
  durationSec: number
): void {
  if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
    if (!track) {
      navigator.mediaSession.playbackState = 'none';
      navigator.mediaSession.metadata = null;
      return;
    }

    const fallbackIcon = `${window.location.origin}/icon.svg`;
    const artworkList: MediaImage[] = [];
    if (track.artworkUrl) {
      artworkList.push(
        { src: track.artworkUrl, sizes: '256x256' },
        { src: track.artworkUrl, sizes: '512x512' }
      );
    } else {
      artworkList.push({ src: fallbackIcon, sizes: '512x512', type: 'image/svg+xml' });
    }

    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist || 'NiceStream',
        album: `${sourceLabel(track.source)} · MP3 ${qualityBadge(track.quality, track.bitrateKbps)}`,
        artwork: artworkList,
      });
    } catch {
      // Ignore MediaMetadata failures in restricted WebViews.
    }

    try {
      navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
    } catch {
      // Ignore unsupported playbackState.
    }
  }

  const nativeBridge = getNativeBridge();
  if (nativeBridge && track) {
    void nativeBridge.updateMetadata?.({
      title: track.title,
      artist: track.artist || 'NiceStream',
      album: `${sourceLabel(track.source)} · MP3 ${qualityBadge(track.quality, track.bitrateKbps)}`,
      artworkUrl: track.artworkUrl,
      durationMs: Math.max(0, Math.round((durationSec || 0) * 1000)),
      positionMs: Math.max(0, Math.round((positionSec || 0) * 1000)),
      isPlaying,
    });
  } else if (nativeBridge && !track) {
    void nativeBridge.stopService?.();
  }
}

export function syncMediaPlaybackPosition(
  isPlaying: boolean,
  positionSec: number,
  durationSec: number
): void {
  if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
    try {
      navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
    } catch {
      // Ignore.
    }

    if (
      typeof navigator.mediaSession.setPositionState === 'function' &&
      Number.isFinite(durationSec) &&
      durationSec > 0
    ) {
      const safePos = Math.min(Math.max(0, Number.isFinite(positionSec) ? positionSec : 0), durationSec);
      try {
        navigator.mediaSession.setPositionState({
          duration: durationSec,
          playbackRate: isPlaying ? 1.0 : 0.0,
          position: safePos,
        });
      } catch {
        // Ignore invalid position state errors on older engines.
      }
    }
  }

  const nativeBridge = getNativeBridge();
  if (nativeBridge) {
    void nativeBridge.setPlaybackState?.({
      isPlaying,
      positionMs: Math.max(0, Math.round((positionSec || 0) * 1000)),
      durationMs: Math.max(0, Math.round((durationSec || 0) * 1000)),
    });
  }
}

export interface MediaActionHandlers {
  onPlay: () => void;
  onPause: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeekTo: (timeSec: number) => void;
  onSeekBy: (deltaSec: number) => void;
  onStop: () => void;
}

export function registerMediaSessionHandlers(handlers: MediaActionHandlers): () => void {
  if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
    const ms = navigator.mediaSession;
    const safeSet = (
      action: MediaSessionAction,
      fn: MediaSessionActionHandler | null
    ) => {
      try {
        ms.setActionHandler(action, fn);
      } catch {
        // Ignore actions unsupported on older browsers/WebViews.
      }
    };

    safeSet('play', () => handlers.onPlay());
    safeSet('pause', () => handlers.onPause());
    safeSet('previoustrack', () => handlers.onPrev());
    safeSet('nexttrack', () => handlers.onNext());
    safeSet('seekto', (details) => {
      if (typeof details.seekTime === 'number' && Number.isFinite(details.seekTime)) {
        handlers.onSeekTo(Math.max(0, details.seekTime));
      }
    });
    safeSet('seekbackward', (details) => {
      const offset = typeof details.seekOffset === 'number' ? details.seekOffset : 10;
      handlers.onSeekBy(-offset);
    });
    safeSet('seekforward', (details) => {
      const offset = typeof details.seekOffset === 'number' ? details.seekOffset : 10;
      handlers.onSeekBy(offset);
    });
    safeSet('stop', () => handlers.onStop());
  }

  let removed = false;
  let removeNative: (() => Promise<void>) | null = null;
  const nativeBridge = getNativeBridge();
  if (nativeBridge?.addListener) {
    void nativeBridge
      .addListener('mediaAction', (event) => {
        if (removed || !event?.action) return;
        switch (event.action) {
          case 'play':
            handlers.onPlay();
            break;
          case 'pause':
            handlers.onPause();
            break;
          case 'prev':
            handlers.onPrev();
            break;
          case 'next':
            handlers.onNext();
            break;
          case 'seek':
            if (typeof event.seekMs === 'number' && Number.isFinite(event.seekMs)) {
              handlers.onSeekTo(Math.max(0, event.seekMs / 1000));
            }
            break;
          case 'stop':
            handlers.onStop();
            break;
        }
      })
      .then((handle) => {
        removeNative = handle.remove;
        if (removed) void handle.remove();
      })
      .catch(() => {
        // Ignore if native listener unavailable.
      });
  }

  return () => {
    removed = true;
    if (removeNative) void removeNative();
  };
}
