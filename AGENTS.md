# Agent notes

Study AI: Express + `node:sqlite` (or remote Turso via HTTP) backend, dependency-free frontend, NagaAI chat.

## Commands

- `npm start` — server on `PORT` (default 12000), needs `.env` for `NAGA_API_KEY`
- `npm test` — unit and API tests, no network or API key required
- `node --test test/api.test.js` — single file

## Layout

- `src/db.js` — async DB adapter (`node:sqlite` locally, Turso Hrana HTTP when `TURSO_DATABASE_URL` is set), schema (notes, note_chunks, note_pages, FTS5 index, conversations, messages, settings), `initRemote()` / `initLocalSync()` migrations
- `src/turso.js` — zero-dependency Turso `/v2/pipeline` HTTP client
- `src/notes/` — `extract.js` (pdfjs, mammoth), `render.js` (PDF page → JPEG, image uploads), `vision.js` (page descriptions), `chunk.js`, `repo.js` (BM25 search)
- `src/ai/` — `client.js` (OpenAI SDK → NagaAI, `isModelId`, `DEFAULT_MODEL`, `describeImage`), `prompt.js`
- `src/routes/` — notes, conversations, chat (SSE), settings
- `public/` — `app.js` UI, `markdown.js` renderer, no build step

## Gotchas

- Chat streams SSE; abort with `res.on('close')` and `!res.writableEnded`, never
  `req.on('close')` — the request closes as soon as the body is read and kills the
  AI stream. `test/api.test.js` guards this.
- Model ids must match `vendor/name` and exist in the live NagaAI catalog
  (`/api/settings/models`, cached 10 min). Stub AI clients in tests must return
  `fake/model` so settings PUT passes.
- Default chat model is `google/gemini-3.5-flash-lite`, chosen for latency;
  vision defaults to `google/gemini-3.8-flash`. The catalog is public, so
  `curl https://api.naga.ac/v1/models` verifies an id without a key — but note
  `/v1/chat/completions` checks auth *before* model validation, so a 401 proves
  nothing about whether an id exists. Check the catalog instead.
- Latency is almost entirely NagaAI time-to-first-token, not this app: `/api/chat`
  emits `meta` in ~0.3s and then waits on upstream. Measured on a live box,
  `gemini-3.8-flash` needs 4-11s to first token while `gemini-3.5-flash-lite`
  needs ~1.5s for the same output. Before optimising anything else, benchmark the
  model — and repeat each run, since variance is large and some ids return 503.
- A saved `model` row in `settings` overrides `DEFAULT_MODEL`, so changing the
  default in code does nothing on an existing database. `PUT /api/settings` with
  `{"model": "..."}` switches it live without a redeploy.
- NagaAI publishes no benchmark scores; model choice is lineage and price only.
- The browser automation tool duplicates typed text in the model input; the UI
  rejects it by design, so verify model changes via `curl` instead.
- `DATA_DIR` defaults to `./data`; delete it to reset local notes and sessions.
- The port comes from `PORT`, then `SERVER_PORT`, then 12000. Pterodactyl-style
  panels (Wispbyte) allocate a fixed port and expose it as `SERVER_PORT`, and
  their startup command must bind it explicitly — there is no `PORT` injection.
- Local SQLite (`DATA_DIR`) needs a persistent filesystem; when `TURSO_DATABASE_URL`
  and `TURSO_AUTH_TOKEN` are set (e.g. on Render Free), data persists in Turso
  without a local disk. `node:sqlite` still requires Node 22.13+ at import time.
- Vision descriptions are appended to `notes.content` as
  `[Page N — visual description]` blocks. `appendPageDescriptions` strips existing
  blocks first, so re-running vision replaces rather than duplicates them — keep
  that invariant or `POST /api/notes/:id/vision` will grow the note each time.
- Vision failures must never fail an upload: the note is created first, then
  `applyVision` records `vision_status` (`none` / `done` / `partial` / `failed`).
  `test/vision.test.js` covers the failure and no-API-key paths.
- `@napi-rs/canvas` is a native module; `pdfjs-dist` must be imported from
  `legacy/build/pdf.mjs` with `isEvalSupported: false` to work under Node.
