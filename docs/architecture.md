# Receiver Architecture

## Runtime Shape

One headless Node.js process runs one Fastify listener and one in-process task queue:

| Listener | Default | Routes |
| --- | --- | --- |
| HTTP | `127.0.0.1:17826` | `/api/v1/health`, `/api/v1/pair`, `/api/v1/submit`, `/api/admin/*`, built Vue SPA |

The host is validated as loopback at config load. The same listener also serves `dist/web` when it exists.

Startup order (`src/server/index.ts`):

1. Parse `--data-dir` / environment / platform default data directory.
2. `ConfigStore.open()` creates `config.toml` on first run, normalizes/validates it, and creates or checks configured directories. Missing runtime/cookie paths become warnings instead of blocking startup, so the UI can fix them.
3. Open SQLite (`receiver.db`), run schema migration (`PRAGMA user_version = 1`), create pairing manager and shared task service.
4. Build and listen the single Fastify app.
5. `TaskQueue.start()` marks tasks left in `running` as failed (interrupted), deletes stale cookie files, then pumps queued tasks.

## Data Model

SQLite tables (`src/server/db.ts`):

### `clients`

| Column | Notes |
| --- | --- |
| `id` | Sender-provided stable client id (validated `[A-Za-z0-9._-]{1,128}`) |
| `name` | Display name |
| `token_hash` | SHA-256 hex of the 64-hex Bearer token; plaintext is never stored |
| `paired_at` | ISO time; re-pairing the same client id replaces the token |
| `last_seen_at` | Last successful authenticated submit |

### `tasks`

Stores task metadata, a config snapshot taken at submit time (`download_directory`, `filename_template`, `ytdlp_path`, `extra_args`, `referer`, `profile_name`), status/progress/exit code/error, output path, and a tail of yt-dlp log output (last 64 KiB). Cookie content is **not** stored here.

Task state machine:

```
queued -> running -> succeeded
                   -> failed
                   -> canceled
queued -> canceled
```

On restart, `running` becomes `failed` with a restart message; `queued` tasks remain queued and are pumped again. `TaskQueue` claims the oldest queued row inside a `BEGIN IMMEDIATE` transaction and respects `download.maxConcurrent`. Queue-full checks use `download.maxPending`.

## Request Flows

### Pairing

1. Admin API `POST /api/admin/pairing/code` generates a random 6-digit code (5-minute TTL, max 10 attempts) held in memory.
2. Sender posts protocol v1 `{ code, token, client: { id, name } }` to `/api/v1/pair`.
3. Receiver strips whitespace from the submitted code, validates payload and code (timing-safe comparison), upserts the client with `sha256(token)`, consumes the code, and returns `{ ok: true, message: "配对成功" }`.
4. Code reuse returns `PAIR_CODE_EXPIRED`; wrong codes count attempts; the 10th wrong attempt returns `429 TOO_MANY_ATTEMPTS`.

### Submit

1. Submit validates protocol version, `clientId`, `Authorization: Bearer <token>`, and `authenticateClient` compares SHA-256 hashes with `timingSafeEqual`.
2. `TaskService.enqueue` resolves the site profile from `URL.hostname`, resolves the download directory and yt-dlp executable (relative paths against the config directory; bare names are searched in `PATH`), and snapshots config into the task row.
3. Cookie pipeline (see below) builds the effective cookie list and writes the task temp file **before** inserting the row. If the queue is full or insert fails, the temp file is removed.
4. The HTTP response returns immediately with `taskId`; the queue runs asynchronously.

### yt-dlp invocation

Runner (`src/server/runner.ts`) builds:

```
--ignore-config --newline --no-playlist --encoding utf-8
-P <downloadDirectory>
-o <filenameTemplate>
[--cookies <task cookie file>]
[--referer <profile referer or pageUrl>]
<global extraArgs...> <preset args...> <profile extraArgs...>
<url>
```

It captures stdout/stderr line-by-line, parses `[download] NN.N%` progress, captures best-effort output paths from destination/merge/move lines, keeps a 64 KiB log tail, and persists progress at most once per second. Exit code 0 → `succeeded`; non-zero/spawn error/signal → `failed`; canceled controller → `canceled`.

`--newline` makes progress lines newline-separated. `PYTHONIOENCODING=utf-8` is set for the child, and `--encoding utf-8` is passed because bundled Windows yt-dlp builds may still emit the console code page (observed with Chinese filenames). This keeps logs and captured output paths valid UTF-8.

### Task files and cleanup

- Task summaries/details include `fileExists`: `null` unless the task is `succeeded` with a non-empty `outputPath`; otherwise an async `fs.stat` check reports whether the path is a regular file. List checks run concurrently. Moving or deleting a file only changes this derived flag and never changes the task status.
- `GET /api/admin/tasks/:id/file` reads only the `outputPath` stored on that task. Missing tasks return 404 `TASK_NOT_FOUND`; non-`succeeded` tasks or tasks without `outputPath` return 409 `TASK_FILE_UNAVAILABLE`; missing/non-regular files return 404 `TASK_FILE_NOT_FOUND`.
- The file response supports single-segment byte ranges (`bytes=start-end`, `bytes=start-`, `bytes=-suffix`) with 200/206 and 416 responses, plus `Accept-Ranges`, `Content-Range`, and `Content-Length`. Only a whitelist of video/audio/image extensions is served inline with its media type; everything else is `application/octet-stream` with `Content-Disposition: attachment`. Filenames use an RFC 5987 `filename*` value.
- `POST /api/admin/tasks/cleanup` runs one `DELETE FROM tasks WHERE status = 'succeeded'` and returns `{ ok: true, data: { deleted } }`. It never touches output files or non-`succeeded` rows.

## Parameter Presets

`src/shared/presets.ts` contains the default MediaDownloader `presetOptions` transcribed from its `configure.cpp` (after MediaDownloader's runtime replacements: resolution selectors become `format_note*=Xp`, and the best-AV selector uses `vcodec^=av`). IDs cover the YouTube best-AV/resolution/audio presets and the “Other Websites” best-AV/audio presets (15 built-ins). Precedence:

- Global `[ytdlp].preset`: `""`/`none` disables; otherwise a built-in preset ID.
- Profile `preset`: `""` inherits global; `none` disables global; an ID overrides it.
- Effective args are `global extraArgs + preset args + profile extraArgs`, so later `-f` or other options override earlier ones. Config snapshots store the merged `extraArgs` array in each task.

Only built-in defaults are supported; MediaDownloader URL-level default options and custom `presetOptions.json` are not imported. Use `extraArgs` for custom parameters. The task detail API/UI (`hasCookies`, `extraArgs`, `filenameTemplate`, `referer`, etc.) displays the full effective yt-dlp command with the cookie path represented by a placeholder.

## Cookie Pipeline

1. Sender cookies are validated/normalized (`name`, `value`, `domain`, `path`, booleans, optional numeric `expirationDate`). Entries with tabs/newlines/NUL or invalid fields are skipped; max 500 cookies. Empty cookie values are valid.
2. If the effective mode is `file`/`merge` and a cookie file is configured, the file is read and parsed as Netscape format. A non-empty file with data lines but no parseable cookies is rejected as `COOKIE_FILE_INVALID`.
3. Effective cookies:
   - `merge`: file entries first, then browser entries override same `domain/path/name` (domain case-insensitive).
   - `browser`: browser entries only.
   - `file`: file entries only.
   - `none`: no cookie file.
4. Effective cookies are written to `<data>/tmp/cookies/<taskId>.txt` with mode `0600`.
   - Netscape columns: `domain`, include-subdomains flag, `path`, secure flag, expiry, `name`, `value`.
   - Leading-dot domains get `TRUE` for include-subdomains.
   - `httpOnly` prefixes the line with `#HttpOnly_`.
   - Session cookies or missing expiry write `0`.
   - Values are written verbatim (no URL encoding).
5. File cookies preserve their original include-subdomains flag when parsed/re-emitted.
6. Temp file is removed after the task reaches a terminal state, after queued cancellation, and for non-queued tasks on startup.

## Site Profile Resolution

`src/server/profiles.ts` normalizes `URL.hostname` (lowercase, trailing dot removed). Pattern matching:

- `*`: matches all hosts, score 0.
- `*.suffix`: matches only subdomains of `suffix`, score `1000 + suffix.length`.
- `pattern`: exact host gets `2000 + pattern.length`; subdomain gets `1000 + pattern.length`.
- Highest score wins; ties break alphabetically by profile name.

Effective values fall back from profile to global config: download directory, yt-dlp path, preset (profile override/`none` or global default), cookie mode, cookie file, extra args (global, then preset, then profile), referer (profile override, else `pageUrl` when `usePageReferer`).

## Validation Rules

- Server hosts must be loopback; ports 1–65535 and distinct.
- Unknown TOML sections/keys are rejected.
- Profile match patterns are validated host patterns; profile names are unique when sent through the admin API.
- `maxConcurrent` 1–16, `maxPending` 1–1000.
- `cookies.mode = file` and profile overrides using `file` require a cookie file.
- Preset values must be empty, `none`, or a built-in preset ID.
- Saving from the admin API validates that yt-dlp resolves executable, download directories are writable (creating them if needed), and cookie files are readable. Startup treats missing paths as warnings (non-strict) so the UI can repair configuration.
- Admin config updates use a serialized promise chain; writes are atomic temp-file + rename with mode `0600`.
- Submit body limit 2 MiB; pair body limit 16 KiB.

## API Responses

Protocol routes (`/api/v1/pair`, `/api/v1/submit`) return the sender-protocol shapes on success and `{ ok: false, error: { code, message } }` on failure. Admin routes return `{ ok: true, data }` or the same error envelope. Fastify parser errors map to `BODY_TOO_LARGE` (413), `INVALID_JSON` (400), `INVALID_REQUEST` (empty body), and `UNSUPPORTED_MEDIA_TYPE` (415).

The task file route is the only admin route that returns a file stream instead of `{ ok: true, data }`; its error responses still use the standard error envelope.

## Security Model

- Loopback only; admin API has no authentication and must not be exposed through tunnels/reverse proxies.
- Pairing token: 64 hex characters generated by sender; receiver verifies format and saves only SHA-256.
- Constant-time compares for pairing code and token hash.
- Cookie content never enters SQLite or task logs; temp files are per-task and deleted.
- Task URLs and yt-dlp output remain in history; URLs may contain sensitive query parameters.
- Task files can only be read through a task's stored `outputPath`; inline serving is restricted to media MIME types, so HTML/SVG/other active content is forced to download as `application/octet-stream`.

## Testing

- `test/cookies.test.ts`: Netscape writer/parser round-trip, httpOnly/session/empty values, merge priority, mode selection.
- `test/profiles.test.ts`: matching specificity, overrides, referer.
- `test/pairing.test.ts`: TTL, attempts, single-use, regeneration.
- `test/config.test.ts`: first-run defaults, TOML round-trip, validation, array-to-record profile update, serialized updates, failed updates preserving current config.
- `test/api.test.ts`: health/pair/submit/401/validation/queue limit, admin config/clients/tasks/runtime/pairing, manual submit cookie file, no cookie leakage.
- `test/task-files.test.ts`: `fileExists` true/false/null and updates after a move, full/range streaming, MIME/disposition safety, 404/409/416 errors, and cleanup preserving files/non-`succeeded` records.
- `test/queue.test.ts`: fake yt-dlp success/failure/cancel, args/cookie merge capture, startup interruption cookie cleanup, queued cancellation.
- `test/helpers.ts`: temp env builder, pairing helper, fake executable script writer, task polling.

Shell-script-based queue tests are skipped on Windows; Node-only tests remain cross-platform.
