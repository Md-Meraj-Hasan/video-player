# NiceStream Song Metadata API

This is an isolated metadata-only backend. It uses Gemini with Google Search grounding to identify canonical song titles, artists, albums, and alternate spellings. It does not search for, host, download, or stream audio.

## Environment

- `GEMINI_API_KEY` — required secret; keep it on Render only.
- `GEMINI_MODEL` — optional; defaults to `gemini-3.5-flash`.
- `ALLOWED_ORIGINS` — optional comma-separated CORS allowlist. Capacitor localhost origins and Vite localhost origins are allowed by default.
- `PORT` — supplied by Render.

## Run

```sh
npm start
```

- `GET /health`
- `POST /api/song-metadata` with JSON `{"query":"vaada hai ye"}`

The response includes metadata query variants and Google Search grounding sources. The API key is never sent to the APK.\n\n## APK integration\n\nAfter deploying the Render service, add a GitHub Actions repository secret named `VITE_NICESTREAM_METADATA_API_URL` with the service's base URL (for example, `https://your-service.onrender.com`). The APK workflow injects this URL at build time. If the secret is absent or the service is unavailable, NiceStream automatically keeps using its existing Audius and Internet Archive search.
