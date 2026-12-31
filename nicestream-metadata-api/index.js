import http from 'node:http';

const PORT = Number(process.env.PORT || 10000);
const API_KEY = process.env.GEMINI_API_KEY || '';
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
const ALLOWED_ORIGINS = new Set(
  (process.env.ALLOWED_ORIGINS || 'capacitor://localhost,http://localhost,https://localhost,http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
);
const WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 20;
const requestWindows = new Map();
const metadataCache = new Map();
const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_BODY_BYTES = 4_000;

function sendJson(res, status, payload, origin) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': origin || 'null',
    'Vary': 'Origin',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(payload));
}

function getClientKey(req) {
  return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown')
    .split(',')[0].trim();
}

function isRateLimited(key) {
  const now = Date.now();
  const window = requestWindows.get(key);
  if (!window || now - window.startedAt >= WINDOW_MS) {
    requestWindows.set(key, { startedAt: now, count: 1 });
    return false;
  }
  window.count += 1;
  return window.count > MAX_REQUESTS_PER_WINDOW;
}

async function readJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) {
      const error = new Error('Request body too large');
      error.status = 413;
      throw error;
    }
  }
  try {
    return JSON.parse(body || '{}');
  } catch {
    const error = new Error('Invalid JSON body');
    error.status = 400;
    throw error;
  }
}

function extractText(payload) {
  const parts = payload?.candidates?.flatMap((candidate) => candidate?.content?.parts || []) || [];
  return parts.map((part) => typeof part.text === 'string' ? part.text : '').join('\n').trim();
}

function parseMetadata(text, originalQuery) {
  const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Gemini returned no structured metadata');
  const parsed = JSON.parse(cleaned.slice(start, end + 1));
  const candidates = Array.isArray(parsed.candidates) ? parsed.candidates : [];
  const queries = [...new Set([
    originalQuery,
    ...candidates.flatMap((item) => [
      item?.title,
      item?.artist && item?.title ? item.artist + ' ' + item.title : '',
      item?.album && item?.title ? item.title + ' ' + item.album : '',
      ...(Array.isArray(item?.aliases) ? item.aliases : []),
    ]),
  ].map((value) => String(value || '').replace(/\s+/g, ' ').trim()).filter((value) => value.length >= 2))].slice(0, 8);

  return {
    originalQuery,
    candidates: candidates.slice(0, 4).map((item) => ({
      title: String(item?.title || '').trim().slice(0, 160),
      artist: String(item?.artist || '').trim().slice(0, 120),
      album: String(item?.album || '').trim().slice(0, 120),
      aliases: Array.isArray(item?.aliases)
        ? item.aliases.map((value) => String(value).trim().slice(0, 120)).filter(Boolean).slice(0, 4)
        : [],
      confidence: Math.max(0, Math.min(1, Number(item?.confidence) || 0)),
    })).filter((item) => item.title),
    queries,
  };
}

async function discoverSongMetadata(query) {
  const cacheKey = query.toLocaleLowerCase().replace(/\\s+/g, ' ').trim();
  const cached = metadataCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  if (!API_KEY) {
    const error = new Error('Gemini API is not configured on the metadata server');
    error.status = 503;
    throw error;
  }

  const prompt = [
    'Identify the most likely real song(s) represented by the user search phrase.',
    'Use Google Search to verify spelling and identify the canonical song title, singer/artist, and album or film when possible.',
    'The query may be Roman Hindi, Roman Urdu, Hindi, Urdu, a partial lyric, misspelled, or phonetic.',
    'Do not invent details. If ambiguous, return up to 3 plausible candidates with lower confidence.',
    'Return ONLY valid JSON with this exact shape:',
    '{"candidates":[{"title":"canonical title","artist":"singer","album":"album or film, or empty","aliases":["alternate title spelling"],"confidence":0.0}]}',
    'Keep titles in their commonly indexed script/spelling and include Roman spelling aliases when useful.',
    'Never return audio files, stream URLs, download links, or lyrics.',
    'User search phrase: ' + JSON.stringify(query),
  ].join('\n');

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent?key=${encodeURIComponent(API_KEY)}`;
  const requestGemini = async (useSearch) => {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt + (useSearch ? '' : '\\nGoogle Search grounding is unavailable for this request. Use your learned knowledge only; mark uncertain matches with low confidence and do not claim live verification.') }] }],
        ...(useSearch ? { tools: [{ googleSearch: {} }] } : {}),
        generationConfig: { temperature: 0.1, maxOutputTokens: 1400, responseMimeType: 'application/json' },
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const payload = await response.json().catch(() => ({}));
    return { response, payload };
  };

  let usedGoogleSearch = true;
  let { response, payload } = await requestGemini(true);
  // Search grounding on Gemini 3+ requires a billing-enabled API project.
  // If a free-tier project rejects only the grounded request, retry once without
  // grounding so song-title discovery and provider search can still work.
  if (response.status === 429) {
    usedGoogleSearch = false;
    ({ response, payload } = await requestGemini(false));
  }
  if (!response.ok) {
    const message = payload?.error?.message || `Gemini request failed (HTTP ${response.status})`;
    const error = new Error(message);
    error.status = response.status === 429 ? 429 : 502;
    throw error;
  }

  const text = extractText(payload);
  const metadata = parseMetadata(text, query);
  const grounding = payload?.candidates?.[0]?.groundingMetadata || {};
  const sources = (grounding.groundingChunks || [])
    .map((chunk) => chunk?.web)
    .filter((web) => web?.uri && web?.title)
    .slice(0, 5)
    .map((web) => ({ title: String(web.title).slice(0, 120), url: String(web.uri) }));

  const result = {
    ...metadata,
    grounded: usedGoogleSearch && sources.length > 0,
    sources,
    webSearchQueries: Array.isArray(grounding.webSearchQueries) ? grounding.webSearchQueries.map((value) => String(value)).slice(0, 5) : [],
    searchEntryPoint: grounding.searchEntryPoint?.renderedContent || null,
  };
  if (metadataCache.size > 500) metadataCache.clear();
  metadataCache.set(cacheKey, { value: result, expiresAt: Date.now() + CACHE_TTL_MS });
  return result;
}

const server = http.createServer(async (req, res) => {
  const origin = String(req.headers.origin || '');
  const allowed = !origin || ALLOWED_ORIGINS.has(origin) || ALLOWED_ORIGINS.has('*');
  if (!allowed) return sendJson(res, 403, { error: 'Origin not allowed' }, 'null');

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': origin || 'null',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin',
    });
    return res.end();
  }

  const url = new URL(req.url || '/', 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/health') {
    return sendJson(res, 200, { ok: true, service: 'nicestream-metadata-api', configured: Boolean(API_KEY) }, origin);
  }

  if (req.method !== 'POST' || url.pathname !== '/api/song-metadata') {
    return sendJson(res, 404, { error: 'Not found' }, origin);
  }

  if (isRateLimited(getClientKey(req))) {
    return sendJson(res, 429, { error: 'Too many metadata requests. Please wait a moment.' }, origin);
  }

  try {
    const body = await readJson(req);
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (query.length < 2 || query.length > 160) {
      return sendJson(res, 400, { error: 'Query must be between 2 and 160 characters' }, origin);
    }
    const result = await discoverSongMetadata(query);
    return sendJson(res, 200, result, origin);
  } catch (error) {
    const status = Number(error?.status) || 502;
    console.error('[NiceStream metadata] request failed:', error?.message || error);
    return sendJson(res, status, {
      error: status >= 500 ? String(error?.message || 'Song metadata discovery failed').slice(0, 240) : error.message,
      code: status === 429 ? 'RATE_LIMITED' : status === 503 ? 'NOT_CONFIGURED' : 'METADATA_DISCOVERY_FAILED',
    }, origin);
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`NiceStream metadata API listening on 0.0.0.0:${PORT}`);
});
