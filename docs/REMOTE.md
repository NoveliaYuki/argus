# Remote access: what a phone may do

The page can be opened from another device of the owner through
`tailscale serve` (never Funnel). Those requests may **read and answer task
questions**. Everything else stays on the desktop.

## How a remote request is told apart

Not by anything in the request. The program opens two listeners, both on
127.0.0.1:

| Listener | Port | Who uses it | Routes |
| --- | --- | --- | --- |
| main | `-port` / `port` | the desktop app and browser on the Mac | all of them |
| remote | `-tailnet-port` / `access.tailnet_port` | `tailscale serve` | the allowed ones below |

A request is remote when it arrived on the remote socket. The mark is put on
the request by the remote listener's own handler before any other check, so
no header, Host, path or query string can set it or clear it. A forged
`Tailscale-User-Login` or `X-Forwarded-Host` sent to the remote port still
gets only the allowed routes; the same headers sent to the main port are
refused, because the main listener never accepts a forwarded request.

On the remote listener every request must also be one that `tailscale serve`
forwarded: the served host name from `access.tailnet_host`, exactly one
`Tailscale-User-Login` of a login in `access.tailnet_logins`, the page's own
https origin on a write, and the per-run token on an action. Tailscale strips
those headers from what a client sends, so a tailnet member cannot forge them
either. This is a second gate; the first is the socket.

The remote listener is on only while `access.tailnet` is on. Set it up:

```
agent-monitor serve -config /path/to/config.json -port 7842 -tailnet-port 7843
tailscale serve --bg --https=443 http://127.0.0.1:7843
```

## Rule of every route

A route that is not in this table is refused on the remote listener, whatever
it does, until it gets a row (and a line in `remoteRules`,
`internal/server/remoterules.go`). Two tests keep the table, the code and
this page the same: one fails for a route registered with no rule, one for a
row that differs from the rule.

"Refused" answers 403 with `{"error":"not available from this device"}`
before the route's handler runs, so nothing changes and no command runs.

| Route | Remote | Why |
| --- | --- | --- |
| `GET /` | allowed | the page's files; refused for `slimes/catalogue/` (hidden design catalogue) and `dev/` (development reload script) |
| `GET /api/` | allowed | the 404 for an unknown API path |
| `GET /api/snapshot` | allowed | state of the page |
| `GET /api/stream` | allowed | live changes; refused with `entities=1` |
| `GET /api/state` | refused | entity records, not used by the page |
| `GET /api/health` | allowed | is it up |
| `POST /api/refresh` | refused | reads every source again, runs their commands |
| `GET /api/session` | allowed | the token the answer needs; it opens nothing else on this listener |
| `GET /api/activity/older` | allowed | older activity lines |
| `GET /api/avatar/author.png` | allowed | the owner's picture |
| `GET /frames/mermaid.html` | allowed | the diagram frame |
| `GET /theme/bundle.json` | allowed | theme files |
| `GET /theme/theme.css` | allowed | theme files |
| `GET /theme/pics/{name...}` | allowed | theme files |
| `GET /theme/` | allowed | the 404 for an unknown theme path |
| `GET /updates/{name...}` | refused | the app's releases, for the app on this computer |
| `GET /api/dev/version` | refused | developer page data (development mode only) |
| `GET /api/board/card` | allowed | read a card |
| `POST /api/board/action` | refused | moves cards, runs the board tool |
| `GET /api/suites/log` | refused | reads a log file |
| `POST /api/suites/action` | refused | starts and stops test runs |
| `POST /api/suites/mode` | refused | changes the queue's mode |
| `GET /api/work` | allowed | the work feed, including task questions |
| `POST /api/work/answer` | allowed | the one write: answer a task question |
| `GET /api/v3/pipeline` | allowed | the pipeline page's data |
| `GET /api/v3/task/{id}` | allowed | task documents |
| `GET /api/v3/job/{id}` | allowed | job pages |
| `GET /api/v3/document/{id}` | refused | a whole report file, also of a confidential project |
| `GET /api/v3/documents/{id}` | refused | the titles of a task's reports, also of a confidential project |
| `GET /api/v3/usage` | allowed | the usage page |
| `GET /api/v3/system` | allowed | the system page |
| `GET /api/v3/expenses` | allowed | the spend tracker ledger (read only) |
| `GET /api/v3/reports/weeks` | allowed | past weeks |
| `GET /api/v3/reports/weeks/{week}` | allowed | one past week |
| `GET /api/v3/reports/failures` | allowed | failures of the last 7 days |
| `GET /api/v3/reports/checks` | allowed | the daily check |
| `GET /api/v3/memory/graph` | allowed | the memory map |
| `GET /api/v3/memory/note/{id}` | allowed | a memory note |
| `GET /api/v3/memory/search` | allowed | memory search |
| `GET /api/prdrafts` | allowed | the list of PR drafts |
| `GET /api/prdrafts/draft/{id}` | allowed | one draft |
| `GET /api/prdrafts/stream` | allowed | live changes of the drafts |
| `GET /api/prdrafts/draft/{id}/refs` | allowed | read |
| `GET /api/prdrafts/draft/{id}/compare` | allowed | read |
| `GET /api/prdrafts/draft/{id}/commit/{sha}` | allowed | read |
| `GET /api/prdrafts/draft/{id}/source` | allowed | read |
| `GET /api/prdrafts/repos` | allowed | read |
| `GET /api/prdrafts/repo/refs` | allowed | read |
| `GET /api/prdrafts/repo/compare` | allowed | read |
| `GET /api/prdrafts/repo/commit/{sha}` | allowed | read |
| `GET /api/prdrafts/repo/source` | allowed | read |
| `POST /api/prdrafts/refresh` | refused | fetches the clones |
| `GET /api/containers` | allowed | the container list |
| `GET /api/containers/stream` | allowed | live changes |
| `GET /api/containers/{id}/logs` | refused | reads container logs |
| `GET /api/containers/{id}/log.txt` | refused | reads container logs |
| `POST /api/containers/refresh` | refused | asks the container engine |
| `POST /api/containers/{id}/{verb}` | refused | start, stop, restart and the like |
| `GET /api/stacks` | allowed | whether the feature is on, and the list, without the path of the folder they lie in |
| `GET /api/stacks/ports` | refused | checks ports |
| `GET /api/stacks/{name}/detect` | refused | checks ports and reads the clone |
| `GET /api/stacks/ops/{op}/stream` | refused | the output of an operation |
| `POST /api/stacks/add` | refused | clones a repository |
| `POST /api/stacks/ops/{op}/cancel` | refused | stops an operation |
| `POST /api/stacks/{name}/{verb}` | refused | runs a stack command |

## Adding a route

1. Register it.
2. Decide: may a phone use it? Only reads, and the answer to a task question,
   are allowed. Anything that writes, runs a command, checks a port, reads a
   log file or is for developers is refused.
3. Add the pattern to `remoteRules` and a row to the table above.

`go test ./internal/server` fails until both are done.
