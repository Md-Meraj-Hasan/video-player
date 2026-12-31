import http from 'node:http';

const PORT = Number(process.env.PORT || 10000);
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-5.4';
const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY || '';
const DEEPSEEK_MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-chat';
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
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
let openAIQuotaBlockedUntil = 0;
const OPENAI_QUOTA_COOLDOWN_MS = 6 * 60 * 60 * 1000;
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
  if (start < 0 || end <= start) throw new Error('AI provider returned no structured song metadata');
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

function buildSongPrompt(query) {
  return [
    'Identify the most likely real song(s) represented by the user search phrase.',
    'Use web search to verify spelling and identify the canonical song title, singer/artist, and album or film when possible.',
    'The query may be Roman Hindi, Roman Urdu, Hindi, Urdu, a partial lyric, misspelled, or phonetic.',
    'Do not invent details. If ambiguous, return up to 3 plausible candidates with lower confidence.',
    'Return ONLY valid JSON with this exact shape:',
    '{"candidates":[{"title":"canonical title","artist":"singer","album":"album or film, or empty","aliases":["alternate title spelling"],"confidence":0.0}]}',
    'Keep titles in their commonly indexed script/spelling and include Roman spelling aliases when useful.',
    'Never return audio files, stream URLs, download links, or lyrics.',
    'User search phrase: ' + JSON.stringify(query),
  ].join('\\n');
}

function getOpenAIText(payload) {
  if (typeof payload?.output_text === 'string') return payload.output_text.trim();
  return (payload?.output || [])
    .filter((item) => item?.type === 'message')
    .flatMap((item) => item?.content || [])
    .filter((item) => item?.type === 'output_text')
    .map((item) => item.text || '')
    .join('\\n').trim();
}

function getOpenAISources(payload) {
  const annotations = (payload?.output || [])
    .flatMap((item) => item?.content || [])
    .flatMap((item) => item?.annotations || []);
  const sources = new Map();
  for (const annotation of annotations) {
    const url = annotation?.url || annotation?.url_citation?.url;
    const title = annotation?.title || annotation?.url_citation?.title || url;
    if (url && title) sources.set(url, { title: String(title).slice(0, 120), url: String(url) });
  }
  return [...sources.values()].slice(0, 5);
}

async function requestOpenAI(query) {
  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + OPENAI_API_KEY,
    },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      tools: [{ type: 'web_search', search_context_size: 'low' }],
      tool_choice: 'required',
      input: buildSongPrompt(query),
      max_output_tokens: 1200,
    }),
    signal: AbortSignal.timeout(25_000),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload?.error?.message || `OpenAI request failed (HTTP ${response.status})`;
    const error = new Error(message);
    error.providerCode = String(payload?.error?.code || payload?.error?.type || '').toLowerCase();
    if (error.providerCode.includes('insufficient_quota') || /no credits remaining|insufficient quota|billing hard limit/i.test(message)) {
      error.noCredits = true;
    }
    error.status = response.status === 429 ? 429 : 502;
    throw error;
  }
  const metadata = parseMetadata(getOpenAIText(payload), query);
  return {
    ...metadata,
    grounded: (payload?.output || []).some((item) => item?.type === 'web_search_call'),
    sources: getOpenAISources(payload),
    webSearchQueries: [],
    searchEntryPoint: null,
    provider: 'openai',
  };
}

async function requestDeepSeek(query) {
  const response = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + DEEPSEEK_API_KEY,
    },
    body: JSON.stringify({
      model: DEEPSEEK_MODEL,
      messages: [
        { role: 'system', content: 'Identify canonical song metadata from user phrases, including Roman Hindi/Urdu, misspellings and partial lyric fragments. Do not invent details. Return only the requested JSON object. You do not have live web search; use your knowledge and return lower confidence when uncertain.' },
        { role: 'user', content: buildSongPrompt(query) },
      ],
      response_format: { type: 'json_object' },
      temperature: 0.1,
      max_tokens: 1400,
    }),
    signal: AbortSignal.timeout(25_000),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload?.error?.message || `DeepSeek request failed (HTTP ${response.status})`;
    const error = new Error(message);
    error.status = response.status === 429 ? 429 : 502;
    throw error;
  }
  const metadata = parseMetadata(payload?.choices?.[0]?.message?.content || '', query);
  return {
    ...metadata,
    grounded: false,
    sources: [],
    webSearchQueries: [],
    searchEntryPoint: null,
    provider: 'deepseek',
  };
}

async function requestGemini(query) {
  const prompt = buildSongPrompt(query);
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
  const request = async (useSearch) => {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt + (useSearch ? '' : '\\nGoogle Search grounding unavailable; use learned knowledge only and mark uncertain matches with low confidence.') }] }],
        ...(useSearch ? { tools: [{ googleSearch: {} }] } : {}),
        generationConfig: { temperature: 0.1, maxOutputTokens: 1400, responseMimeType: 'application/json' },
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const payload = await response.json().catch(() => ({}));
    return { response, payload };
  };
  let usedGoogleSearch = true;
  let response;
  let payload;
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    // Use Google Search grounding on the first attempt only; if overloaded, retry
    // the lighter non-grounded request with bounded backoff.
    ({ response, payload } = await request(attempt === 0));
    if (!response.ok && attempt === 0 && (response.status === 429 || response.status === 503)) {
      usedGoogleSearch = false;
      ({ response, payload } = await request(false));
    }
    if (response.ok) break;
    lastError = new Error(payload?.error?.message || `Gemini request failed (HTTP ${response.status})`);
    lastError.status = response.status === 429 ? 429 : 502;
    if (response.status !== 429 && response.status !== 503) throw lastError;
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
  }
  if (!response.ok) throw lastError || new Error('Gemini is temporarily unavailable');
  const metadata = parseMetadata(extractText(payload), query);
  const grounding = payload?.candidates?.[0]?.groundingMetadata || {};
  const sources = (grounding.groundingChunks || [])
    .map((chunk) => chunk?.web)
    .filter((web) => web?.uri && web?.title)
    .slice(0, 5)
    .map((web) => ({ title: String(web.title).slice(0, 120), url: String(web.uri) }));
  return {
    ...metadata,
    grounded: usedGoogleSearch && sources.length > 0,
    sources,
    webSearchQueries: Array.isArray(grounding.webSearchQueries) ? grounding.webSearchQueries.map(String).slice(0, 5) : [],
    searchEntryPoint: grounding.searchEntryPoint?.renderedContent || null,
    provider: 'gemini',
  };
}

async function discoverSongMetadata(query) {
  const cacheKey = query.toLocaleLowerCase().replace(/\\s+/g, ' ').trim();
  const cached = metadataCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  if (!OPENAI_API_KEY && !DEEPSEEK_API_KEY && !GEMINI_API_KEY) {
    const error = new Error('No AI API key is configured on the metadata server');
    error.status = 503;
    throw error;
  }

  let result;
  let openAIError;
  if (OPENAI_API_KEY && Date.now() >= openAIQuotaBlockedUntil) {
    try {
      result = await requestOpenAI(query);
    } catch (error) {
      openAIError = error;
      if (error?.noCredits) openAIQuotaBlockedUntil = Date.now() + OPENAI_QUOTA_COOLDOWN_MS;
      console.error('[NiceStream metadata] OpenAI failed; trying Gemini fallback:', error?.message || error);
    }
  }
  let deepSeekError;
  if (!result && DEEPSEEK_API_KEY) {
    try {
      result = await requestDeepSeek(query);
    } catch (error) {
      deepSeekError = error;
      console.error('[NiceStream metadata] DeepSeek failed; trying Gemini fallback:', error?.message || error);
    }
  }
  let geminiError;
  if (!result && GEMINI_API_KEY) {
    try {
      result = await requestGemini(query);
    } catch (error) {
      geminiError = error;
    }
  }
  if (!result) {
    const failures = [
      openAIError && ('OpenAI: ' + (openAIError.noCredits ? 'credits exhausted' : String(openAIError.message || 'failed').slice(0, 100))),
      deepSeekError && ('DeepSeek: ' + String(deepSeekError.message || 'failed').slice(0, 100)),
      geminiError && ('Gemini: ' + String(geminiError.message || 'failed').slice(0, 100)),
    ].filter(Boolean);
    if (failures.length) {
      const combined = new Error(failures.join('; '));
      combined.status = [openAIError, deepSeekError, geminiError].some((error) => Number(error?.status) === 429) ? 429 : 502;
      throw combined;
    }
    throw new Error('Song metadata discovery failed');
  }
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
    return sendJson(res, 200, { ok: true, service: 'nicestream-metadata-api', configured: Boolean(OPENAI_API_KEY || DEEPSEEK_API_KEY || GEMINI_API_KEY), providers: { openai: Boolean(OPENAI_API_KEY), deepseek: Boolean(DEEPSEEK_API_KEY), gemini: Boolean(GEMINI_API_KEY) } }, origin);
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
