/**
 * Meraj Video Player — Native Capacitor Bridge & UI Logic
 * Communicates with parent src/js/app.js via 'meraj-video-native' protocol.
 */

let videos = [];
let currentVideoIndex = -1;
let lastPlayedVideoId = (() => { try { return localStorage.getItem('merajLastPlayedVideoId') || ''; } catch (_) { return ''; } })();
let currentFolder = '__all__';
let videoSortMode = (() => { try { return localStorage.getItem('merajVideoSortMode') || 'time'; } catch (_) { return 'time'; } })();
const videoNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
let isControlsLocked = false;
let unlockButtonTimer = null;
let controlsHideTimer = null;
let currentDisplayMode = 'fit';
let isLandscapeLocked = false;

let reqCounter = 0;
const pendingRequests = new Map();

const $ = (id) => document.getElementById(id);

function formatTime(seconds) {
  if (isNaN(seconds) || seconds < 0) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

// ========================================================
// 1. NATIVE BRIDGE REQUEST DISPATCHER (Exact Parent Match)
// ========================================================
function callNative(action, payload = {}) {
  return new Promise((resolve, reject) => {
    const requestId = 'req_' + (++reqCounter) + '_' + Date.now();
    pendingRequests.set(requestId, { resolve, reject });

    window.parent.postMessage({
      bridge: 'meraj-video-native',
      requestId,
      action,
      payload
    }, '*');

    setTimeout(() => {
      if (pendingRequests.has(requestId)) {
        pendingRequests.delete(requestId);
        reject(new Error('Native request timeout: ' + action));
      }
    }, 12000);
  });
}

// Listen for replies from parent src/js/app.js
window.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg) return;
  if (msg.type === 'meraj-video-refresh-library') { scanDeviceVideos(); return; }

  // Handle native result
  if (msg.bridge === 'meraj-video-native-result' && msg.requestId) {
    const pending = pendingRequests.get(msg.requestId);
    if (pending) {
      pendingRequests.delete(msg.requestId);
      if (msg.ok) pending.resolve(msg.result);
      else pending.reject(new Error(msg.error || 'Native bridge call failed'));
    }
    return;
  }

  // Handle hardware Android back button
  if (msg.type === 'meraj-video-native-back') {
    const frame = $('video-frame');
    if (frame && !frame.classList.contains('hidden')) {
      collapseVideo();
    } else {
      returnToAudio();
    }
    return;
  }

  // Handle parent navigating away from video tab
  if (msg.type === 'meraj-video-parent-hide') {
    const video = $('video-element');
    if (video) video.pause();
  }
});

// ========================================================
// 2. AUDIO RETURN & SCAN LOGIC
// ========================================================
function returnToAudio() {
  const video = $('video-element');
  if (video) video.pause();
  // Exact trigger handled by src/js/app.js
  window.parent.postMessage({ type: 'meraj-video-switch-audio' }, '*');
}

async function scanDeviceVideos() {
  const emptyTitle = $('empty-title');
  const emptyDesc = $('empty-description');
  if (emptyTitle) emptyTitle.textContent = "Scanning device for videos…";
  if (emptyDesc) emptyDesc.textContent = "Please wait while local files are loaded.";

  try {
    // Device videos need media permission; Nice Downloader's own saved files do not.
    const perm = await callNative('permission');
    const permissionDenied = !!(perm && perm.granted === false);
    let items = [];
    if (!permissionDenied) {
      const result = await callNative('scan', { type: 'video' });
      items = (result && (result.items || result.videos)) || (Array.isArray(result) ? result : []);
    }
    // Always include the app's own Download/NiceDownloader files, even if
    // the user has not granted access to the rest of device media.
    try {
      const downloaded = await callNative('listDownloadedVideos');
      const saved = downloaded?.items || [];
      const knownUris = new Set(items.map(x => String(x.uri || '')));
      const knownFiles = new Set(items.map(x => String(x.name || '').toLowerCase() + '|' + String(x.size || 0)));
      items = items.concat(saved.filter(x => x.uri &&
        !knownUris.has(String(x.uri)) &&
        !knownFiles.has(String(x.name || '').toLowerCase() + '|' + String(x.size || 0))));
    } catch (downloadListError) {
      console.warn('[Meraj Video] Nice Downloader library scan unavailable:', downloadListError);
    }

    videos = items.map((x) => ({
      id: String(x.id || x.uri),
      uri: x.uri,
      mimeType: x.mimeType || x.type || 'video/*',
      name: (x.name || 'Unknown Video').replace(/\.[^.]+$/, ''),
      title: (x.name || 'Unknown Video').replace(/\.[^.]+$/, ''),
      path: x.relativePath || x.path || 'Device Videos',
      // RELATIVE_PATH is a full directory such as Downloads/new_movies/; use its last segment.
      folder: x.relativePath ? (x.relativePath.replace(/\/+$/, '').split('/').filter(Boolean).pop() || 'Device Videos') : 'Device Videos',
      playlistName: x.playlistName || '',
      playlistIndex: Number(x.playlistIndex ?? -1),
      isNiceDownload: String(x.id || '').startsWith('nice-downloader-'),
      duration: Number(x.duration || 0) > 1000 ? Math.floor(Number(x.duration) / 1000) : Number(x.duration || 0),
      size: Number(x.size || 0),
      modifiedAt: Number(x.modifiedAt || x.dateModified || x.dateAdded || x.date || 0),
      thumbnail: null
    }));

    if (videos.length > 0) {
      $('empty-library')?.classList.add('hidden');
      $('video-status')?.classList.add('hidden');
      renderFolders();
      renderPlaylist();
      fetchThumbnails();
    } else {
      if (emptyTitle) emptyTitle.textContent = permissionDenied ? "Permission Needed" : "No videos found";
      if (emptyDesc) emptyDesc.textContent = permissionDenied
        ? "Nice Downloader files are still shown when available. Grant video permission to browse other device videos."
        : "No video files were detected on this device storage.";
    }
  } catch (err) {
    console.error('[Meraj Video] Scan error:', err);
    if (emptyTitle) emptyTitle.textContent = "Scan could not complete";
    if (emptyDesc) emptyDesc.textContent = "Tap ⟳ Rescan to try again.";
  }
}

// Background thumbnail loader using getThumbnail bridge
async function fetchThumbnails() {
  for (let i = 0; i < Math.min(videos.length, 30); i++) {
    const v = videos[i];
    if (!v.thumbnail && v.id) {
      try {
        const thumbResult = await callNative('getThumbnail', { id: v.id, uri: v.uri });
        if (thumbResult?.thumbnail) {
          v.thumbnail = thumbResult.thumbnail;
          const img = document.querySelector(`[data-thumb-index="${i}"]`);
          if (img) img.src = v.thumbnail;
        }
      } catch (_) {}
    }
  }
}

// ========================================================
// 3. PLAYBACK & PREPARE PLAYBACK BRIDGE
// ========================================================
async function playVideoAtIndex(index, queueItems = videos) {
  if (index < 0 || index >= videos.length) return;
  currentVideoIndex = index;
  const item = videos[index];
  lastPlayedVideoId = String(item.id || item.uri || '');
  try { localStorage.setItem('merajLastPlayedVideoId', lastPlayedVideoId); } catch (_) {}
  renderPlaylist();

  const displayName = item.title || item.name;

  // Videos must be played by the native AndroidX Media3 ExoPlayer Activity.
  // Do not route content:// URIs through the HTML <video> element or copy them to cache.
  try {
    const queue = queueItems.map((v) => ({
      uri: v.uri,
      name: v.title || v.name || 'Video',
      mimeType: v.mimeType || v.type || 'video/*'
    }));
    const result = await callNative('launchVideo', {
      id: item.id,
      uri: item.uri,
      name: displayName,
      mimeType: item.mimeType || item.type || 'video/*',
      theme: (() => { try { return localStorage.getItem('merajMusicTheme') || 'default'; } catch (_) { return 'default'; } })(),
      queue
    });
    if (!result?.opened) throw new Error('Native Media3 player did not open.');
    renderPlaylist();
  } catch (err) {
    console.error('[Meraj Video] Media3 launch failed:', err);
    const status = $('video-status');
    if (status) {
      status.textContent = 'Could not open this video in Media3 ExoPlayer. Please rescan and try again.';
      status.classList.remove('hidden');
    }
  }
}

function collapseVideo() {
  const video = $('video-element');
  if (video) video.pause();
  $('media-stage')?.classList.add('hidden');
  $('video-frame')?.classList.add('hidden');
}

// ========================================================
// 4. LOCK SYSTEM & OVERLAY CONTROLS
// ========================================================
function lockPlayer() {
  isControlsLocked = true;
  $('video-frame')?.classList.add('is-locked');
  $('video-overlay-controls')?.classList.add('hidden');
  $('video-speed-menu')?.classList.add('hidden');
  $('video-overlay-volume-panel')?.classList.add('hidden');
  showFloatingUnlock();
}

function unlockPlayer() {
  isControlsLocked = false;
  $('video-frame')?.classList.remove('is-locked');
  $('video-floating-unlock')?.classList.add('hidden');
  clearTimeout(unlockButtonTimer);
  showControls();
}

function showFloatingUnlock() {
  const unlockBtn = $('video-floating-unlock');
  if (!unlockBtn) return;
  unlockBtn.classList.remove('hidden');
  clearTimeout(unlockButtonTimer);
  unlockButtonTimer = setTimeout(() => {
    if (isControlsLocked) unlockBtn.classList.add('hidden');
  }, 3500);
}

function showControls() {
  if (isControlsLocked) return;
  $('video-overlay-controls')?.classList.remove('hidden');
  resetControlsTimer();
}

function hideControls() {
  if (isControlsLocked) return;
  $('video-overlay-controls')?.classList.add('hidden');
  $('video-speed-menu')?.classList.add('hidden');
  $('video-overlay-volume-panel')?.classList.add('hidden');
  clearTimeout(controlsHideTimer);
}

function resetControlsTimer() {
  clearTimeout(controlsHideTimer);
  const video = $('video-element');
  if (video && !video.paused) {
    controlsHideTimer = setTimeout(() => hideControls(), 4000);
  }
}

// ========================================================
// 5. PLAYLIST & FOLDERS RENDERING
// ========================================================
function renderPlaylist() {
  const playlistEl = $('playlist');
  const playlistGroupsEl = $('playlist-groups');
  const trackCountEl = $('track-count');
  const searchInput = $('video-search');
  if (!playlistEl) return;

  const query = (searchInput?.value || '').toLowerCase().trim();
  const filtered = videos.filter(v => {
    const matchesSearch = (v.title || '').toLowerCase().includes(query);
    const matchesFolder = (currentFolder === '__all__' || v.folder === currentFolder);
    return matchesSearch && matchesFolder;
  });
  const sorted = [...filtered].sort((a, b) => {
    if (videoSortMode === 'name') return videoNameCollator.compare(a.title || '', b.title || '');
    if (videoSortMode === 'number') {
      const numsA = (a.title || '').match(/\d+/g) || [];
      const numsB = (b.title || '').match(/\d+/g) || [];
      const numA = numsA.length ? Number(numsA[numsA.length - 1]) : Number.MAX_SAFE_INTEGER;
      const numB = numsB.length ? Number(numsB[numsB.length - 1]) : Number.MAX_SAFE_INTEGER;
      return (numA - numB) || videoNameCollator.compare(a.title || '', b.title || '');
    }
    const toMillis = value => { const n = Number(value || 0); return n > 0 && n < 1000000000000 ? n * 1000 : n; };
    return (toMillis(b.modifiedAt) - toMillis(a.modifiedAt)) || videoNameCollator.compare(a.title || '', b.title || '');
  });
  const sortSelect = $('video-sort');
  if (sortSelect && sortSelect.value !== videoSortMode) sortSelect.value = videoSortMode;

  if (trackCountEl) trackCountEl.textContent = filtered.length;
  if (playlistGroupsEl) {
    const groups = new Map();
    filtered.filter(v => v.playlistName).forEach(v => {
      if (!groups.has(v.playlistName)) groups.set(v.playlistName, []);
      groups.get(v.playlistName).push(v);
    });
    playlistGroupsEl.innerHTML = Array.from(groups.entries()).map(([name, entries]) => {
      entries.sort((a,b) => (a.playlistIndex < 0 ? 999999 : a.playlistIndex) - (b.playlistIndex < 0 ? 999999 : b.playlistIndex));
      const safeName = String(name).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
      return '<button type="button" class="downloaded-playlist-card" data-playlist-name="' + safeName + '"><span class="downloaded-playlist-icon">▤</span><span class="downloaded-playlist-copy"><strong>' + safeName + '</strong><small>' + entries.length + ' downloaded videos · Tap to play</small></span><span class="downloaded-playlist-play">▶</span></button>';
    }).join('');
    playlistGroupsEl.querySelectorAll('[data-playlist-name]').forEach(button => {
      button.addEventListener('click', () => {
        const group = filtered.filter(v => v.playlistName === button.dataset.playlistName).sort((a,b) => (a.playlistIndex < 0 ? 999999 : a.playlistIndex) - (b.playlistIndex < 0 ? 999999 : b.playlistIndex));
        if (group.length) playVideoAtIndex(videos.indexOf(group[0]), group);
      });
    });
  }

  if (filtered.length === 0) {
    playlistEl.innerHTML = `<div class="playlist-empty">No videos found. Tap ⟳ Rescan to refresh.</div>`;
    return;
  }

  playlistEl.innerHTML = sorted.map((v) => {
    const originalIndex = videos.indexOf(v);
    const isActive = originalIndex === currentVideoIndex;
    const isLastPlayed = !!lastPlayedVideoId && String(v.id || v.uri || '') === lastPlayedVideoId;
    return `
      <div class="video-item ${isActive ? 'active' : ''} ${isLastPlayed ? 'last-played' : ''}" data-index="${originalIndex}">
        <div class="video-thumb">
          ${v.thumbnail ? `<img src="${v.thumbnail}" class="thumb-img" data-thumb-index="${originalIndex}" alt="">` : '▶'}
        </div>
        <div class="video-meta">
          <strong>${v.title}${isLastPlayed ? ' <span class="last-played-badge">LAST PLAYED</span>' : ''}</strong>
          <small>${formatTime(v.duration)} • ${v.folder}</small>
        </div>
      </div>
    `;
  }).join('');

  playlistEl.querySelectorAll('.video-item').forEach(row => {
    row.addEventListener('click', () => {
      const idx = parseInt(row.getAttribute('data-index'), 10);
      playVideoAtIndex(idx, sorted);
    });
  });
}

function renderFolders() {
  const folderStrip = $('video-folder-strip');
  if (!folderStrip) return;
  const folders = new Set();
  videos.forEach(v => { if (v.folder) folders.add(v.folder); });

  folderStrip.innerHTML = `<div class="folder-chip ${currentFolder === '__all__' ? 'active' : ''}" data-folder="__all__">All (${videos.length})</div>` +
    Array.from(folders).map(f => `
      <div class="folder-chip ${currentFolder === f ? 'active' : ''}" data-folder="${f}">${f}</div>
    `).join('');

  folderStrip.querySelectorAll('.folder-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      currentFolder = chip.getAttribute('data-folder');
      folderStrip.querySelectorAll('.folder-chip').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      renderPlaylist();
    });
  });
}

// ========================================================
// 6. INITIALIZATION & EVENT BINDINGS
// ========================================================
function init() {
  const video = $('video-element');
  const frame = $('video-frame');
  const overlay = $('video-overlay-controls');
  const playBtn = $('video-overlay-play');
  const seekbar = $('video-seekbar');
  const curTime = $('video-current-time');
  const totTime = $('video-total-time');

  // Bottom Audio Return (Exact Bridge Match)
  $('bottom-audio-return')?.addEventListener('click', (e) => {
    e.preventDefault();
    returnToAudio();
  });

  // Rescan Buttons
  $('rescan-library-top')?.addEventListener('click', scanDeviceVideos);
  const sortSelect = $('video-sort');
  if (sortSelect) {
    sortSelect.value = videoSortMode;
    sortSelect.addEventListener('change', () => {
      videoSortMode = ['time', 'name', 'number'].includes(sortSelect.value) ? sortSelect.value : 'time';
      try { localStorage.setItem('merajVideoSortMode', videoSortMode); } catch (_) {}
      renderPlaylist();
    });
  }
  // Tap the palette icon to cycle solid premium themes; selection syncs with audio.
  const videoThemeToggle = $('video-theme-toggle');
  const videoThemeNames = ['default','green','red','silver','graphite','blue','ocean','sunset','gold','ice'];
  const applyVideoTheme = (theme, save=true) => {
    if (!videoThemeNames.includes(theme)) theme = 'default';
    document.documentElement.dataset.videoTheme = theme;
    if (videoThemeToggle) { videoThemeToggle.dataset.theme = theme; videoThemeToggle.setAttribute('aria-label', 'Color theme: '+theme+'; tap to change'); videoThemeToggle.title = 'Theme: '+theme+' · tap to change'; }
    if (save) { try { localStorage.setItem('merajMusicTheme', theme); } catch (_) {} }
  };
  let savedVideoTheme = 'default';
  try { savedVideoTheme = localStorage.getItem('merajMusicTheme') || 'default'; } catch (_) {}
  applyVideoTheme(savedVideoTheme, false);
  videoThemeToggle?.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    const current = document.documentElement.dataset.videoTheme || 'default';
    applyVideoTheme(videoThemeNames[(videoThemeNames.indexOf(current)+1)%videoThemeNames.length]);
  });
  window.addEventListener('storage', (e) => { if (e.key === 'merajMusicTheme' && e.newValue) applyVideoTheme(e.newValue, false); });
  $('bottom-download')?.addEventListener('click', () => {
    window.parent.postMessage({ type: 'meraj-video-open-download' }, '*');
  });
  $('choose-video')?.addEventListener('click', scanDeviceVideos);

  // Play / Pause
  playBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!video) return;
    if (video.paused) {
      video.play();
      playBtn.textContent = '❚❚';
      resetControlsTimer();
    } else {
      video.pause();
      playBtn.textContent = '▶';
      clearTimeout(controlsHideTimer);
    }
  });

  video?.addEventListener('play', () => {
    if (playBtn) playBtn.textContent = '❚❚';
    resetControlsTimer();
  });

  video?.addEventListener('pause', () => {
    if (playBtn) playBtn.textContent = '▶';
    showControls();
  });

  video?.addEventListener('ended', () => {
    if (currentVideoIndex < videos.length - 1) {
      playVideoAtIndex(currentVideoIndex + 1);
    } else if (playBtn) {
      playBtn.textContent = '▶';
      showControls();
    }
  });

  video?.addEventListener('timeupdate', () => {
    if (!seekbar || seekbar.matches(':active')) return;
    const cur = video.currentTime || 0;
    const dur = video.duration || 0;
    if (curTime) curTime.textContent = formatTime(cur);
    if (dur > 0) {
      if (totTime) totTime.textContent = formatTime(dur);
      seekbar.value = Math.floor((cur / dur) * 1000);
    }
  });

  seekbar?.addEventListener('input', () => {
    const dur = video?.duration || 0;
    if (dur > 0 && curTime) curTime.textContent = formatTime((seekbar.value / 1000) * dur);
  });

  seekbar?.addEventListener('change', () => {
    const dur = video?.duration || 0;
    if (dur > 0 && video) video.currentTime = (seekbar.value / 1000) * dur;
    resetControlsTimer();
  });

  // Transport: Rewind 15s | Previous | Next | Forward 15s
  $('video-overlay-rewind')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (video) video.currentTime = Math.max(0, video.currentTime - 15);
    resetControlsTimer();
  });

  $('video-overlay-forward')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (video) video.currentTime = Math.min(video.duration || 0, video.currentTime + 15);
    resetControlsTimer();
  });

  $('video-overlay-previous')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (currentVideoIndex > 0) playVideoAtIndex(currentVideoIndex - 1);
    else if (video) video.currentTime = 0;
  });

  $('video-overlay-next')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (currentVideoIndex < videos.length - 1) playVideoAtIndex(currentVideoIndex + 1);
  });

  // Display Fit Modes (Fit -> Zoom -> Stretch)
  $('video-overlay-display')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!video) return;
    const label = $('video-display-label');
    if (currentDisplayMode === 'fit') {
      currentDisplayMode = 'zoom';
      video.style.objectFit = 'cover';
      if (label) label.textContent = 'Zoom';
    } else if (currentDisplayMode === 'zoom') {
      currentDisplayMode = 'stretch';
      video.style.objectFit = 'fill';
      if (label) label.textContent = 'Stretch';
    } else {
      currentDisplayMode = 'fit';
      video.style.objectFit = 'contain';
      if (label) label.textContent = 'Fit';
    }
    resetControlsTimer();
  });

  // Volume Slider
  $('video-overlay-volume')?.addEventListener('click', (e) => {
    e.stopPropagation();
    $('video-overlay-volume-panel')?.classList.toggle('hidden');
  });

  $('video-overlay-volume-slider')?.addEventListener('input', (e) => {
    if (!video) return;
    video.volume = e.target.value / 100;
  });

  // Playback Speed
  $('video-overlay-speed')?.addEventListener('click', (e) => {
    e.stopPropagation();
    $('video-speed-menu')?.classList.toggle('hidden');
  });
  $('video-speed-menu')?.querySelectorAll('[data-speed]').forEach((button) => {
    button.addEventListener('click', (e) => {
      e.stopPropagation();
      const speed = Number(button.getAttribute('data-speed'));
      if (!Number.isFinite(speed) || !video) return;
      video.playbackRate = speed;
      const label = $('video-overlay-speed-label');
      if (label) label.textContent = speed === 1 ? '1×' : `${speed}×`;
      $('video-speed-menu')?.classList.add('hidden');
      resetControlsTimer();
    });
  });

  $('video-overlay-lock')?.addEventListener('click', (e) => { e.stopPropagation(); lockPlayer(); });
  $('video-floating-unlock')?.addEventListener('click', (e) => { e.stopPropagation(); unlockPlayer(); });
  $('collapse-video-stage')?.addEventListener('click', (e) => { e.stopPropagation(); collapseVideo(); });
  frame?.addEventListener('click', (e) => {
    if (e.target.closest('button, input, .video-speed-menu, .video-overlay-volume-panel')) return;
    if (isControlsLocked) showFloatingUnlock();
    else if (overlay?.classList.contains('hidden')) showControls();
    else resetControlsTimer();
  });

  $('video-overlay-landscape')?.addEventListener('click', async (e) => {
    e.stopPropagation();
    isLandscapeLocked = !isLandscapeLocked;
    try {
      await callNative('orientation', { orientation: isLandscapeLocked ? 'landscape' : 'portrait' });
    } catch (_) {
      try {
        if (isLandscapeLocked && screen.orientation?.lock) await screen.orientation.lock('landscape');
        else screen.orientation?.unlock?.();
      } catch (_) {}
    }
  });

  $('video-search')?.addEventListener('input', renderPlaylist);
  $('video-tab-all')?.addEventListener('click', () => {
    currentFolder = '__all__';
    $('video-tab-all')?.classList.add('selected');
    $('video-tab-folders')?.classList.remove('selected');
    renderFolders(); renderPlaylist();
  });
  $('video-tab-folders')?.addEventListener('click', () => {
    $('video-tab-folders')?.classList.add('selected');
    $('video-tab-all')?.classList.remove('selected');
    $('video-folder-strip')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
  $('bottom-library')?.addEventListener('click', () => {
    currentFolder = '__all__'; renderFolders(); renderPlaylist();
    $('video-tab-all')?.classList.add('selected');
    $('video-tab-folders')?.classList.remove('selected');
  });
  $('bottom-folders')?.addEventListener('click', () => $('video-tab-folders')?.click());
  $('share-video-app')?.addEventListener('click', () => {
    window.parent.postMessage({ type: 'meraj-video-share-app' }, '*');
  });

  // Avoid the previous duplicate welcome/library screens.
  $('welcome-screen')?.classList.add('hidden');
  $('player-screen')?.classList.remove('hidden');
  scanDeviceVideos();
}

document.addEventListener('DOMContentLoaded', init, { once: true });


/* Refresh iframe viewport measurements after Android resumes or rotates the app. */
(() => {
  const root = document.documentElement;
  let frame = 0;
  const syncVideoViewport = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const height = Math.max(1, window.innerHeight || root.clientHeight || 1);
      root.style.setProperty('--video-viewport-height', height + 'px');
    });
  };
  ['resize', 'orientationchange', 'pageshow'].forEach(name =>
    window.addEventListener(name, syncVideoViewport, { passive: true })
  );
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) syncVideoViewport();
  });
  syncVideoViewport();
})();
