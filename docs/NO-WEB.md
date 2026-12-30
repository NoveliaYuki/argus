# Running without browser pages (`-no-web`)

`agent-monitor -no-web` (or `AGENT_MONITOR_NO_WEB=1`, also `true`) serves no
browser page. It is for a program that reads the server's data over HTTP on
`127.0.0.1` and never loads the page. The desktop app, [Argus](DESKTOP.md),
works with such a server: its pages are built into it.

## What answers 404

Every path that only the browser page needs: `/` and
`/index.html`, the page's scripts, styles, fonts, images, icons and manifest
(`app/...`, `v3/...`, `sections/...`, `slimes/...`, `vendor/...`, `icons/...`,
`favicon.svg`, `manifest.webmanifest`) and the sandboxed diagram frame
`/frames/mermaid.html`. The answer is a bare 404: no body, no redirect.
`-web-dir` is ignored, and so is the development live reload.

## What stays (unchanged status and body)

Every `/api/...` route and stream, the theme pack files, health checks and the
PR preview data. The routes:

- Core: `GET /api/health`, `/api/session`, `/api/snapshot`, `/api/stream`
  (SSE), `/api/activity/older`, `/api/avatar/author.png`.
- Theme pack: `GET /theme/bundle.json`, `/theme/theme.css`,
  `/theme/pics/{name...}`.
- Work and the v3 pages: `GET /api/work`, `POST /api/work/answer`,
  `GET /api/v3/pipeline`, `/api/v3/task/{id}`, `/api/v3/job/{id}`,
  `/api/v3/document/{id}`, `/api/v3/documents/{id}`,
  `/api/v3/usage`, `/api/v3/system`, `/api/v3/reports/weeks`,
  `/api/v3/reports/weeks/{week}`, `/api/v3/reports/failures`,
  `/api/v3/reports/checks`, `/api/v3/memory/graph`,
  `/api/v3/memory/note/{id}`, `/api/v3/memory/search`.
- PR previews: `GET /api/prdrafts`, `/api/prdrafts/stream` (SSE),
  `/api/prdrafts/draft/{id}` with `/source`, `/refs`, `/compare`,
  `/commit/{sha}`; `POST /api/prdrafts/refresh`.
- Containers: `GET /api/containers`, `/api/containers/stream` (SSE),
  `/api/containers/{id}/logs` (SSE), `/api/containers/{id}/log.txt`;
  `POST /api/containers/refresh`, `/api/containers/{id}/{verb}`.
- Add from repository: `GET /api/stacks`, `/api/stacks/ports`,
  `/api/stacks/{name}/detect`, `/api/stacks/ops/{op}/stream` (SSE);
  `POST /api/stacks/add`, `/api/stacks/ops/{op}/cancel`,
  `/api/stacks/{name}/{verb}`.
- Task board and test queue: `GET /api/board/card`, `/api/suites/log`;
  `POST /api/board/action`, `/api/suites/action`, `/api/suites/mode`.

An unknown `/api/...` path still answers the JSON 404 and an unknown
`/theme/...` path the plain one. The `Host`, `Origin` and token checks are the
same as without the flag.

## Checking the setting

`agent-monitor check -no-web` and `agent-monitor print -no-web` accept the
flag (or the variable) and say that browser pages are off: `check` on its
output, `print` on its error output, so that the settings it prints stay valid
JSON. The server prints the same sentence at start.

The test `TestNoWeb` (`cmd/agent-monitor/main_noweb_test.go`) starts the server
with and without the flag and compares status and body of the routes above
(every GET, and every POST sent with the session token against a demo setup in a
temporary home), and the first message of each stream. Only the fields that
change between two calls are blanked first: the clock fields (`serverTime`,
`generated_at`, `last_run`, `checkedAt`, `changedAt`, `updatedAt`), the demo
times (`done_at`, `changed`, `created`), the ages (`generated_age_s`,
`fresh_s`, `age_s`) and the per-run `token`. Every browser path checked with the
flag is shown to answer 200 with content without it.
