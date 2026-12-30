# The v3 data endpoints (the Agents page)

Read-only `GET` endpoints under `/api/v3/`, served by `internal/v3`. They sit behind the same Host, Origin and fetch-metadata checks as every other read; every response carries `Cache-Control: no-store`. Shapes: `UI-V3-CONTRACTS.md` (agent-sys side). The reports (past weeks, failures, daily check) are in [REPORTS-API.md](REPORTS-API.md). Other pages add endpoints to the same package (see "Adding an endpoint").

| Endpoint | agent-sys command (argv built by the monitor, no shell) |
| --- | --- |
| `GET /api/v3/pipeline` | `asys pipeline --json` |
| `GET /api/v3/task/{T-n}` | `asys task show T-n --json --with-md` |
| `GET /api/v3/job/{J-n}` | `asys worker show J-n --json --with-files` |
| `GET /api/v3/document/{J-n or T-n}?name=` | the command of that job or task, then one file (see "Written reports") |
| `GET /api/v3/documents/{T-n}` | the command of the task and of each of its ended jobs (see "Written reports") |

Ids are checked first (`^T-[0-9]{1,12}$`, `^J-[0-9]{1,12}$`); a bad id is a `400` and nothing runs.

## Configuration

```json
"work": { "asys": { "bin": "/opt/asys/bin/asys", "env": { "ASYS_HOME": "~/.asys", "ASYS_PYTHON": "/usr/bin/python3" }, "timeout": 15 } }
```

`bin` is a full path; `env` takes only `ASYS_*` names (added to `PATH HOME LANG LC_ALL TMPDIR USER LOGNAME`); `timeout` is 1-120 s (default 15). The program runs in `/`, its output is capped at 8 MB, a run past the timeout is stopped. Read at start.

## Answers

A good answer is the JSON of asys (every key kept, unknown ones too; every text and every key passed through the redaction step, and keys that become equal numbered " (2)", " (3)" so that no value is lost) plus:

* `source`: `"live"` or `"demo"`;
* `fresh_s`: whole seconds since asys was run for this answer (`0` when just read; the pipeline is reused for 2 s, a task or job for 1 s, and requests that arrive during a run share it).

Failures are `{"error": "...", "source": "..."}`:

| Code | When | `source` |
| --- | --- | --- |
| 400 | an id or `scale` that is not valid | `none` (`demo` for scale) |
| 404 | asys says the task or job is not found (stderr names "not found", "no such ...", "unknown task/job"); in demo, an unknown id | `live` / `demo` |
| 502 | asys failed (first stderr line), timed out, printed invalid JSON, a non-object or a schema other than 1 | `live` |
| 503 | `work.asys.bin` is not set (live mode) | `off` |

`GET /api/v3/task/{id}`, `GET /api/v3/job/{id}` and `GET /api/v3/documents/{id}` take `?click`: the reader has just opened what the page shows, so the commands for it rest only 250 ms after their last run and may take the place kept for such reads (`internal/runlimit`). A request that is given up (the page was left) stops the command it alone waits for.

Live mode never serves fixtures.

## Written reports

A job's result, or a task's `delivered`, `result_summary` or criteria (`done_means`: an entry's evidence, or an entry written as words), may name a Markdown report. The answers of the task and the job have the optional key `documents`: the names, as written, whose file can be opened now. A name that is not in it stays text on the page. A name that redaction would change is one of those: it is never in `documents` or in a list, a request for it is refused, and a title taken from a file name is redacted like a heading.

Both routes are for the program's own page only: on the remote listener ([REMOTE.md](../REMOTE.md)) `/api/v3/document` and `/api/v3/documents` are refused with `403`, for every project, because a report is a whole file and the server cannot tell whether its project is confidential. A page opened over the remote route shows no Reports section and no error. The task and job answers are the same on both listeners; once a document route has refused the page, it names the reports of their `documents` in plain words.

`GET /api/v3/document/{id}?name=<the name as written>` answers `{schema, source, id, name, title, date, md, stamp}`: the first heading (else the file's name), the time the file was last written, its text, redacted, and a stamp of that writing. With `&have=<stamp>` a file that was not written since is answered `304` without a body, after every check below; the page asks so for the report it shows. Nothing is ever written. The name is looked up in that job's or task's own text, so a request cannot ask for a path of its own. The file is handed over only when all of this holds:

* the name stands in the text, ends in `.md` and has no `..` in it;
* with every link resolved, it is a regular `.md` file inside `work/<project>/`, the project of the job's or task's own task, or `runs/<task>/`, that task's run folder, both in the agent system's home (`ASYS_HOME` of `work.asys.env`, else of the program's environment). Another project's folder, another task's run folder, what lies directly in `work/` and a project folder that is itself a link are refused; a task without a project has its run folder only;
* neither the job nor its task is masked: `asys` answers `masked` in place of a job or task of a confidential project, or with no project, to a reader who may not see it, and nothing of it is handed out;
* it has at most 1 MB, as a memory note.

A job's answer names only its task, so the project is read with `asys task show`; a task that cannot be read gives its answer's error. A relative name is looked for in the job's run folder, in the folder it worked in and those above it (as far as they are in the two folders), in the task's project folder, in its run folder, then in `work/`, `runs/` and from the home (`work/...`). Every refusal is the same `404`; a file that is too large is a `413`, an id of another shape a `400` and nothing runs.

**A `304` without a command.** A `304` hands over nothing, so it needs no new question to the agent system while nothing its answer came from has changed. For both routes the server holds, per address, the last answer that was checked in full: its stamp, when it was checked, and the size and time of every file it came from. Those are the report files, with every place where a name was looked for (so a file that appears there is seen), and the agent system's job database with its log, `org.json`, `config.json` and the task's own file. A request whose `If-None-Match` is that stamp in quotes is a `304` at once while all of them are as they were and the full check is less than 60 s old; the page sends the header with the stamp it holds. Every other request is checked in full as above, and a body is never made from what is held, so the check that a project is not confidential runs before every body. At most 16 addresses are held, the oldest check going first. Not held: a refusal, a partial list, the report of a masked job or task (its empty list is held like any other), a check that looked at more than 512 places or that used the answer of a run begun before it, and anything in the demo. Refresh forgets all. **What may show up to 60 s later:** a change that touches none of those files (such a project that turns confidential is answered `304`, with nothing, for up to that long), and a report written into a run or working folder that did not exist at the check.

`GET /api/v3/documents/{T-n}` answers `{schema, source, task, documents: [{job, name, title, date}], stamp}`, and with `?have=<stamp>` a `304` without a body while the list reads the same. It lists the reports that the results of the task's ended jobs name, and those of the task's own `delivered` and `result_summary`, the newest first; `job` is the job or the task whose text names the report and under whose id it opens. A report is listed once, however its name is written, as a job's where a job names it too. Of the jobs, at most the last 100 are looked through; when older ones are left out, `last` (left out otherwise) is that number, and the page says so under the list. What the ended jobs' results say is read with one `asys worker list --task {T-n} --json` for the task (its rows hold each job's `result`, as the JSON text that is stored, `run_dir` and `cwd`: what `worker show` tells of the job, as far as the list uses it); a job that row does not give is read by `worker show`, the newest first. All lists together run one command at a time. A request that is given up stops the command it waits for at once, unless another request waits for it too, and nothing is kept of a command that was stopped. A request asks for single jobs for 2 s, the wait for that one command of another list included, and then answers with what it has. With `?click` (the page's first list of a task) the task's `show` and the one `worker list` go before what is read in the background; the single jobs never do. `partial: true` (left out otherwise) says that not every ended job was read, because of that limit or because a job could not be read, and `unread` how many were not; the next request goes on, with the jobs never asked for first and then those that failed. A result that names a report is read once; one that names none is asked for again after 5 minutes, or after Refresh, and such an asking that fails counts as one: the next is 5 minutes later. Without an agent system home (`ASYS_HOME`) no report can be opened, and a list is empty without a command. Of each file only the first 8 KB are read for the title, and a file that is gone leaves the list with the next request. The page asks for the list each time it reads the task, and no push tells of a report file, so it also asks every 5 s for the report that is open, or for the list beside the open task, an empty one too, while the server pushes the work (without that the task itself is read every 5 s). A report that is withdrawn (`404`, `413`) then leaves the page. While a list is partial, or when its first reading failed, the page also asks after 2 s, then 4 s, while nothing new comes. It asks for nothing while the page is hidden or no document is open, and never again after a `403`.

## What the Agents page reads

The page derives its boxes and connections from these answers (`web/v3/agents-model.js`); no `agents` view is added to the server:

* the top box (the configured top lane name in live mode) is the lane of kind `orchestrator`, each coordinator box a lane of kind `coordinator`, each worker box a step with status `running` (a step that ended in the last 4 minutes stays as a faded box);
* a coordinator is connected to each worker of its tasks; the top box to a coordinator for which it has an open mission (a task of its lane that is not done or cancelled) with a child task, or a task whose `parent` is that mission, open in the coordinator's lane;
* a coordinator is connected to the top box while a request of `GET /api/work` `vault.pending` names it as `requester`;
* the needs-the-owner badge and the side panel's questions come from `needs_owner` of `GET /api/work`, the list the rail counts; `tasks[].needs_owner`, at most one question a task, stands in only while the work feed has not answered yet or its last reading failed (away from Agents after a failure only when read since the feed's last good reading). After a failure the list also keeps what the feed listed last and the pipeline cannot hold: a question of a task in no lane that names no coordinator, and, of a task listed with several questions that the pipeline still shows asking, every one but the one it shows.
* the server has the work feed read again at once where the two differ: for a `tasks[].needs_owner` question that the feed does not list, once for each question and the time it was asked (the same words asked later are another question), and for a question the pipeline held at its last reading, holds no more and the feed still lists.

Optional, additive key: `lanes[].model` (the model the agent itself runs on). The demo sets it; when it is absent the box shows the model of its latest running worker.

## Demo mode

Without a configuration (demo source) the same endpoints serve invented fixtures that follow the contract: an Orchestrator lane (vault pending and passes, missions that split into children of the coordinators), four coordinators (North, Harbor, Quill, Ember), 34 tasks in every state, every review badge (`NONE VERIFIED PARTIAL UNCHECKED STALE FIX_NEEDED PROVISIONAL`), long and short step pipelines, overlapping (parallel) jobs, deaths with cause and `cause_class`, 18 running jobs of mixed kinds and models (3 to 6 under each coordinator, 1 under the Orchestrator), a task document in the work-item format for every task and a job document (spec, journal, result, log tail) for every job. Times are relative to now. Task states are `planned active waiting needs_owner done cancelled`; a stalled task is `state: "active"` with `stalled: true` (and `stalled_reason`). `T-99` is a test task holding unsafe markup for the Markdown renderer. Answering a question through `POST /api/work/answer` in demo mode turns its task `active` and removes its question here too.

`GET /api/v3/pipeline?scale=N` (demo only, `1 <= N <= 30`, else 400; ignored in live mode) serves a deterministic synthetic pipeline with N coordinator lanes (plus the Orchestrator lane), 44 or more tasks and about 200 steps, with `after` and `parent` edges; its tasks (`T-1000` and up) and jobs (`J-5000` and up) answer the task and job endpoints.

## Adding an endpoint

In a new file of `internal/v3`, write `func registerX(s *Service, r Router)` that registers the handlers, add `func init() { registrars = append(registrars, registerX) }`, and answer through `s.respond(w, r, ask{argv, ttl, demo})` (the same errors, caching and redaction) or call `s.query` / `s.runJSON` directly.
