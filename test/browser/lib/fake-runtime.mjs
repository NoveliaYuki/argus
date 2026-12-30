// An invented container runtime for the checks of the Containers section: an
// HTTP server on a unix socket that answers like the Docker Engine API, with
// invented containers.

import { existsSync, unlinkSync } from 'node:fs';
import http from 'node:http';

const secretToken = 'ghp_' + 'Q7w'.repeat(12);

/** @typedef {{ Id: string, name: string, Image: string, State: string, Status: string, started: string, restarts?: number, built?: string,
 *   Ports: { IP?: string, PrivatePort: number, PublicPort?: number, Type: string }[], project?: string }} FakeContainer */

// The two containers of the invented "shop" project, one running and one exited.
function shopContainers(now, iso) {
  return [
    {
      Id: 'a1'.repeat(32),
      name: 'web-frontend',
      Image: 'invented/web:2.4',
      State: 'running',
      Status: 'Up 2 hours (healthy)',
      started: iso(now - 2 * 3600 - 13 * 60),
      restarts: 2,
      built: iso(now - 3 * 86400),
      Ports: [
        { IP: '0.0.0.0', PrivatePort: 80, PublicPort: 8080, Type: 'tcp' },
        { IP: '::', PrivatePort: 80, PublicPort: 8080, Type: 'tcp' },
      ],
      project: 'shop',
    },
    {
      Id: 'b2'.repeat(32),
      name: 'orders-db',
      Image: 'invented/db:16',
      State: 'exited',
      Status: 'Exited (143) 3 hours ago',
      started: iso(now - 5 * 3600),
      Ports: [],
      project: 'shop',
    },
  ];
}

// The containers of no project, in the other states.
function looseContainers(now, iso) {
  return [
    {
      Id: 'c3'.repeat(32),
      name: 'queue',
      Image: 'invented/queue:3',
      State: 'running',
      Status: 'Up 12 minutes (unhealthy)',
      started: iso(now - 12 * 60),
      Ports: [
        { IP: '127.0.0.1', PrivatePort: 5672, PublicPort: 5672, Type: 'tcp' },
        { PrivatePort: 15672, Type: 'tcp' },
      ],
    },
    {
      Id: 'd4'.repeat(32),
      name: 'cache',
      Image: 'invented/cache:7',
      State: 'paused',
      Status: 'Up 1 hour (Paused)',
      started: iso(now - 3600),
      Ports: [11211, 11212, 11213, 11214, 11215].map((p) => ({ IP: '0.0.0.0', PrivatePort: p, PublicPort: p, Type: 'tcp' })),
    },
    {
      Id: 'e5'.repeat(32),
      name: 'nightly-worker',
      Image: 'invented/worker:1',
      State: 'restarting',
      Status: 'Restarting (1) 4 seconds ago',
      started: iso(now - 4),
      Ports: [],
    },
    {
      Id: 'f6'.repeat(32),
      name: 'search-index',
      Image: 'invented/search:8',
      State: 'running',
      Status: 'Up 20 seconds (health: starting)',
      started: iso(now - 20),
      Ports: [],
    },
  ];
}

/** @returns {FakeContainer[]} */
function inventContainers() {
  const now = Math.floor(Date.now() / 1000);
  const iso = (s) => new Date(s * 1000).toISOString();
  return [...shopContainers(now, iso), ...looseContainers(now, iso)];
}

// Writes one log line as the runtime frames it, in three pieces.
function frameWriter(res) {
  return (stream, text, stamp = new Date().toISOString()) => {
    const payload = Buffer.from(stamp + ' ' + text + '\n');
    const hdr = Buffer.alloc(8);
    hdr[0] = stream;
    hdr.writeUInt32BE(payload.length, 4);
    const all = Buffer.concat([hdr, payload]);
    // Split inside the header and inside the payload.
    res.write(all.subarray(0, 5));
    res.write(all.subarray(5, 5 + Math.floor(payload.length / 2)));
    res.write(all.subarray(5 + Math.floor(payload.length / 2)));
  };
}

/**
 * A container runtime on a Unix socket, over invented containers, that records
 * what it is asked for.
 */
export class FakeRuntime {
  /**
   * Sets the invented containers up; nothing listens yet.
   * @param {string} sock the socket's path
   */
  constructor(sock) {
    this.sock = sock;
    /** @type {FakeContainer[]} */
    this.containers = inventContainers();
    this.requests = [];
    this.logStreams = 0;
    this.openLogs = new Map(); // container id -> set of functions that end a followed log
    this.writers = new Map(); // container id -> set of functions that write a log line
    this.history = new Map(); // container id -> the lines of its log, newest last
    this.quiet = new Set(); // containers whose log holds only what a check writes
    this.beats = new Map(); // container id -> health lines written so far
    this.slowTail = 0; // ms between the two halves of a replayed tail
    this.holdLogs = false; // a followed log is asked for and not answered
    this.heldLogs = 0;
    this.samples = new Map();
    this.cpu = new Map(); // container id -> [CPU time, system CPU time] handed out so far
    this.actDelay = 0; // how long start, stop and restart take (ms)
    this.server = null;
  }
  /**
   * Writes lines into a container's log, to whoever follows it and into the
   * tail a later stream starts with: also while the program is away. A line
   * is a text, or { text, stamp } to set its time.
   * @param {string} id
   * @param {(string | { text: string, stamp?: string })[]} lines
   */
  write(id, lines) {
    const log = this.history.get(id) || [];
    this.history.set(id, log);
    for (const l of lines) {
      const line = { stream: 1, stamp: new Date().toISOString(), ...(typeof l === 'string' ? { text: l } : l) };
      log.push(line);
      for (const send of this.writers.get(id) || []) send(line.stream, line.text, line.stamp);
    }
    if (log.length > 1000) log.splice(0, log.length - 1000);
  }
  /**
   * Writes n numbered lines at once to a container's log.
   * @param {string} id
   * @param {number} n
   * @param {string} [word]
   */
  burst(id, n, word = 'burst') {
    this.write(
      id,
      Array.from({ length: n }, (_, i) => word + ' line ' + (i + 1) + ' of ' + n),
    );
  }
  /**
   * Counts the requests seen so far whose "METHOD /path" starts with `prefix`.
   * @param {string} [prefix]
   * @returns {number}
   */
  count(prefix = '') {
    return this.requests.filter((r) => r.startsWith(prefix)).length;
  }
  /**
   * The container with that Id, or undefined.
   * @param {string} id
   */
  find(id) {
    return this.containers.find((c) => c.Id === id);
  }
  /**
   * Listens on the socket, over a stale file left there.
   * @returns {Promise<void>}
   */
  start() {
    if (existsSync(this.sock)) unlinkSync(this.sock);
    this.server = http.createServer((req, res) => this.serve(req, res));
    // A socket that cannot be opened rejects, so that the caller's clean-up runs.
    return new Promise((resolve, reject) =>
      /** @type {import('node:http').Server} */ (this.server).once('error', reject).listen(this.sock, resolve),
    );
  }
  /**
   * Closes the server and its connections and removes the socket.
   * @returns {Promise<void>}
   */
  stop() {
    if (!this.server) return Promise.resolve();
    const s = this.server;
    this.server = null;
    return /** @type {Promise<void>} */ (
      new Promise((resolve) => {
        s.close(() => resolve());
        s.closeAllConnections();
      })
    ).then(() => {
      if (existsSync(this.sock)) unlinkSync(this.sock);
    });
  }
  /**
   * Answers with JSON.
   * @param {import('node:http').ServerResponse} res
   * @param {number} code
   * @param {unknown} v
   */
  json(res, code, v) {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(v));
  }
  /**
   * Records a request and answers it as the runtime's API would.
   * @param {any} req an http.IncomingMessage
   * @param {import('node:http').ServerResponse} res
   */
  serve(req, res) {
    const url = new URL(req.url, 'http://localhost');
    this.requests.push(req.method + ' ' + url.pathname);
    const parts = url.pathname.split('/').filter(Boolean);
    if (url.pathname === '/_ping') return res.end('OK');
    if (req.method === 'GET' && url.pathname === '/containers/json') return this.#list(res);
    if (parts[0] === 'images' && parts.length === 3 && parts[2] === 'json') return this.#image(res, parts[1]);
    if (parts[0] === 'containers' && parts.length === 3) return this.#container(req, res, parts, url);
    return this.#noPage(res);
  }

  #noPage(res) {
    return this.json(res, 404, { message: 'page not found' });
  }

  #list(res) {
    return this.json(
      res,
      200,
      this.containers.map((c) => ({
        Id: c.Id,
        Names: ['/' + c.name],
        Image: c.Image,
        State: c.State,
        Status: c.Status,
        Created: 1700000000,
        ImageID: 'sha256:' + c.Id,
        Ports: c.Ports,
        Labels: c.project ? { 'com.docker.compose.project': c.project } : {},
      })),
    );
  }

  #image(res, ref) {
    const c = this.find(ref.replace('sha256:', ''));
    if (!c || !c.built) return this.json(res, 404, { message: 'No such image' });
    return this.json(res, 200, { Id: ref, Created: c.built });
  }

  // The routes of one container: /containers/{id}/{what}.
  #container(req, res, parts, url) {
    const [, id, what] = parts;
    const c = this.find(id);
    if (!c) return this.json(res, 404, { message: 'No such container: ' + id });
    if (req.method === 'POST') {
      if (this.actDelay) return setTimeout(() => this.act(res, c, what), this.actDelay);
      return this.act(res, c, what);
    }
    if (req.method !== 'GET') return this.#noPage(res);
    if (what === 'json') return this.#inspect(res, c);
    if (what === 'stats') return this.stats(res, c, url);
    if (what === 'logs') return this.logs(req, res, c);
    return this.#noPage(res);
  }

  #inspect(res, c) {
    return this.json(res, 200, {
      Id: c.Id,
      RestartCount: c.restarts || 0,
      State: { Status: c.State, StartedAt: c.started },
      Config: { Tty: false },
    });
  }
  /**
   * One stats sample: each adds half a second of the container's CPU time
   * and four seconds of the computer's (two cores), so the CPU use between
   * two samples is exactly 25%; 64 MiB in use, 16 MiB of it page cache,
   * within 512 MiB.
   * @param {import('node:http').ServerResponse} res
   * @param {FakeContainer} c
   * @param {URL} url
   */
  stats(res, c, url) {
    if (c.State !== 'running' && c.State !== 'paused') return this.json(res, 409, { message: 'not running' });
    if (url.searchParams.get('stream') !== 'false') return this.json(res, 400, { message: 'one sample only' });
    const [cpu, sys] = this.cpu.get(c.Id) || [0, 0];
    // web-frontend: idle (2%) for its first samples, then a burst (160%), then the usual 25%.
    const n = (this.samples.get(c.Id) || 0) + 1;
    this.samples.set(c.Id, n);
    const inc = c.Id === 'a1'.repeat(32) ? (n <= 6 ? 4e7 : n <= 8 ? 3.2e9 : 5e8) : 5e8;
    this.cpu.set(c.Id, [cpu + inc, sys + 4e9]);
    return this.json(res, 200, {
      cpu_stats: { cpu_usage: { total_usage: cpu + inc }, system_cpu_usage: sys + 4e9, online_cpus: 2 },
      precpu_stats: { cpu_usage: { total_usage: 0 } },
      memory_stats: { usage: 64 * 1048576, limit: 512 * 1048576, stats: { inactive_file: 16 * 1048576 } },
    });
  }
  /**
   * Does start, stop or restart to a container.
   * @param {import('node:http').ServerResponse} res
   * @param {FakeContainer} c
   * @param {string} verb
   */
  act(res, c, verb) {
    if (verb === 'start' && c.State === 'running') return res.writeHead(304).end();
    // Like a real runtime, a stop ends the container's followed logs.
    if (verb === 'stop' || verb === 'restart') for (const end of this.openLogs.get(c.Id) || []) end();
    if (verb === 'start' || verb === 'restart') {
      Object.assign(c, { State: 'running', Status: 'Up Less than a second', started: new Date().toISOString() });
    } else if (verb === 'stop') {
      Object.assign(c, { State: 'exited', Status: 'Exited (0) Less than a second ago' });
    } else {
      return this.json(res, 404, { message: 'page not found' });
    }
    return res.writeHead(204).end();
  }
  /**
   * The whole log (not followed): a fixed set of lines, and for the db
   * container a log of about 6 MB (more than Copy takes).
   * @param {import('node:http').ServerResponse} res
   * @param {FakeContainer} c
   */
  fullLog(res, c) {
    res.writeHead(200, { 'Content-Type': 'application/vnd.docker.multiplexed-stream' });
    const big = c.Id === 'b2'.repeat(32);
    const n = big ? 60000 : 3000;
    const stamp = '2026-01-02T03:04:05.000000000Z ';
    let out = [];
    for (let i = 0; i < n; i++) {
      const text =
        (i === 7 ? 'token=' + secretToken + ' seen' : 'full-log line ' + String(i).padStart(6, '0') + (big ? ' ' + 'x'.repeat(80) : '')) +
        '\n';
      const payload = Buffer.from(stamp + text);
      const hdr = Buffer.alloc(8);
      hdr[0] = i % 5 === 4 ? 2 : 1;
      hdr.writeUInt32BE(payload.length, 4);
      out.push(hdr, payload);
    }
    res.end(Buffer.concat(out));
  }
  /**
   * Answers a log request: the whole log, or the tail and then, for a running
   * container, what is written from then on.
   * @param {any} req an http.IncomingMessage
   * @param {import('node:http').ServerResponse} res
   * @param {FakeContainer} c
   */
  logs(req, res, c) {
    if (new URL(req.url, 'http://x').searchParams.get('follow') !== '1') return this.fullLog(res, c);
    if (this.holdLogs) return void this.heldLogs++;
    this.logStreams++;
    res.writeHead(200, { 'Content-Type': 'application/vnd.docker.multiplexed-stream' });
    this.#startLog(c);
    const frame = frameWriter(res);
    // The answer starts even when the log is empty.
    res.flushHeaders();
    const tail = Number(new URL(req.url, 'http://x').searchParams.get('tail')) || Infinity;
    const replay = this.history.get(c.Id).slice(-tail);
    const send = (part) => {
      for (const l of part) frame(l.stream, l.text, l.stamp);
    };
    const { follow, timers } = this.#follower(req, res, c, frame);
    if (!this.slowTail) {
      send(replay);
      return follow();
    }
    const half = Math.ceil(replay.length / 2);
    send(replay.slice(0, half));
    timers.later = setTimeout(() => {
      send(replay.slice(half));
      follow();
    }, this.slowTail);
  }

  // The startup lines are the container's own log: a later stream carries
  // them again, with their original time, in the tail it asks for.
  #startLog(c) {
    if (!this.history.has(c.Id)) {
      const stamp = new Date().toISOString();
      this.history.set(
        c.Id,
        this.quiet.has(c.Id)
          ? []
          : [
              [1, c.name + ' starting up'],
              [1, 'listening on :8080'],
              [2, 'warning: using token=' + secretToken + ' from the environment'],
              [1, '\x1b[32mready\x1b[0m in 412 ms'],
            ].map(([stream, text]) => ({ stream, stamp, text })),
      );
    }
  }

  // What happens once the tail is sent: returns follow, which ends the stream of
  // a stopped container or follows a running one, and the timers it clears.
  #follower(req, res, c, frame) {
    const timers = { beat: /** @type {NodeJS.Timeout | number} */ (0), later: /** @type {NodeJS.Timeout | number} */ (0) };
    let finished = false;
    const ends = this.openLogs.get(c.Id) || new Set();
    this.openLogs.set(c.Id, ends);
    const writers = this.writers.get(c.Id) || new Set();
    this.writers.set(c.Id, writers);
    const done = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timers.later);
      clearInterval(timers.beat);
      ends.delete(end);
      writers.delete(frame);
      this.logStreams--;
    };
    const end = () => {
      done();
      res.end();
    };
    req.on('close', done);
    const follow = () => {
      // The log of a stopped container ends after its tail; a running one follows.
      if (c.State !== 'running') return end();
      ends.add(end);
      writers.add(frame);
      if (this.quiet.has(c.Id)) return;
      timers.beat = setInterval(() => {
        const n = (this.beats.get(c.Id) || 0) + 1;
        this.beats.set(c.Id, n);
        this.write(c.Id, ['GET /health 200 (' + n + ')']);
      }, 400);
    };
    return { follow, timers };
  }
}
