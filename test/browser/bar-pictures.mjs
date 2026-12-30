#!/usr/bin/env node
// Pictures of the one bar over every page and opened page, on invented data and an invented container
// runtime, at 1440x900 and 1100x720. It is not one of the checks: it asserts nothing. Beside each picture it
// writes one line of bar.jsonl: the bar's height, padding, type sizes, texts, mark and rail.
//
//   node test/browser/bar-pictures.mjs --out DIR [--theme light] [--look professional] [--only a,b] [--chrome PATH]
//
// Pictures: the pages, an opened coordinator, job, task, container log, stack, pull request and note,
// Preferences, the bar while Refresh runs and after the server cannot be read.

import http from 'node:http';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Harness, sleep } from './lib/harness.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf('--' + name);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const LOOK = arg('look', 'slimes');
const ONLY = arg('only', '') ? arg('only', '').split(',') : null;
const SIZES = [
  [1440, 900],
  [1100, 720],
];
const sockDir = mkdtempSync(path.join(tmpdir(), 'ambarp-'));

function runtime(sock) {
  const list = Array.from({ length: 12 }, (_, i) => ({
    Id: (16 + i).toString(16).repeat(32),
    name: 'invented-' + String(i + 1).padStart(2, '0'),
  }));
  const json = (res, v) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(v));
  };
  const server = http.createServer((req, res) => {
    const url = new URL(/** @type {string} */ (req.url), 'http://localhost');
    const [kind, id, what] = url.pathname.split('/').filter(Boolean);
    if (kind === '_ping') return res.end('OK');
    if (kind === 'containers' && id === 'json') {
      return json(
        res,
        list.map((c) => ({
          Id: c.Id,
          Names: ['/' + c.name],
          Image: 'invented/web:1',
          State: 'running',
          Status: 'Up 2 hours',
          Created: 1700000000,
          ImageID: 'sha256:' + c.Id,
          Ports: [],
          Labels: {},
        })),
      );
    }
    if (kind === 'containers' && what === 'json')
      return json(res, {
        Id: id,
        RestartCount: 0,
        State: { Status: 'running', StartedAt: new Date().toISOString() },
        Config: { Tty: true },
      });
    if (kind === 'containers' && what === 'logs') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.docker.raw-stream' });
      for (let i = 1; i <= 40; i++) res.write(new Date().toISOString() + ' invented line ' + i + '\n');
      return url.searchParams.get('follow') === '1' ? undefined : res.end();
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{"message":"not here"}');
  });
  return new Promise((r) => server.listen(sock, () => r(server)));
}

const FACTS = `(() => {
  const shown = (n) => !!n && n.getClientRects().length > 0 && getComputedStyle(n).visibility !== 'hidden';
  const px = (sel) => { const n = [...document.querySelectorAll(sel)].find(shown); return n ? getComputedStyle(n).fontSize + '/' + getComputedStyle(n).fontWeight : ''; };
  const bar = document.getElementById('topbar'), s = getComputedStyle(bar), rail = document.querySelector('.rail');
  const head = '#topbar .section-head:not([hidden]) ';
  return {
    height: bar.getBoundingClientRect().height, padding: s.paddingLeft + ' ' + s.paddingRight,
    title: px(head + '.section-title'), kind: px(head + '.page-kind'), extra: px(head + '.section-extra'), status: px('#live-text'),
    mark: [...document.querySelectorAll('#topbar :is(.logo-slot, .brand-mark)')].filter(shown).map((n) => n.id || n.className.toString()).join(' '),
    slimes: [...document.querySelectorAll('.mascot, .slime')].filter(shown).length,
    rail: shown(rail) ? Math.round(rail.getBoundingClientRect().width) : 0,
    text: bar.innerText.replace(/\\s+/g, ' ').trim()
  };
})()`;

async function thePages(c) {
  const { shoot, go, section, want } = c;
  for (const id of ['agents', 'memory', 'usage', 'system', 'containers', 'pr-previews']) {
    if (!want(id)) continue;
    await go('#/' + id, section(id));
    await shoot(id, id === 'memory' ? 1200 : 500);
  }
}

async function theOpenedDocuments(c) {
  const { shoot, go, doc, want } = c;
  for (const [name, hash, kind] of [
    ['opened-coordinator', '#/agents/coordinator/North', 'coordinator'],
    ['opened-task', '#/agents/task/T-41', 'task'],
    ['opened-job', '#/agents/job/J-91', 'job'],
  ]) {
    if (!want(name)) continue;
    await go(hash, doc(kind));
    await shoot(name);
  }
}

async function theContainerLog(c) {
  const { h, E, shoot, go, section, back, want } = c;
  if (want('opened-container-log')) {
    await go('#/containers', section('containers'));
    await h.until(`!!document.querySelector('.ctr-row .ctr-name')`, 10000);
    await E(`document.querySelector('.ctr-row .ctr-name').click()`);
    await h.until(back('containers'), 8000);
    await shoot('opened-container-log', 900);
  }
}

async function theStack(c) {
  const { h, E, shoot, go, section, back, want } = c;
  if (want('opened-stack')) {
    await go('#/containers', `${section('containers')} && !!document.querySelector('.stk-trigger')`);
    await E(`document.querySelector('.stk-trigger').click()`);
    await h.until(back('containers'), 8000);
    await shoot('opened-stack');
    await E(`window.dispatchEvent(new Event('argus:back'))`);
  }
}

async function thePullRequest(c) {
  const { h, E, shoot, go, back, want } = c;
  if (want('opened-pull-request')) {
    const link = '#section-pr-previews .section-body a[href^="#/pr-previews/"]';
    await go('#/pr-previews', `!!document.querySelector('${link}')`);
    await E(`document.querySelector('${link}').click()`);
    await h.until(back('pr-previews'), 8000);
    await shoot('opened-pull-request', 900);
  }
}

async function theNote(c) {
  const { E, shoot, go, want } = c;
  if (want('opened-note')) {
    const id = await E(`fetch('/api/v3/memory/graph').then((r) => r.json()).then((g) => g.nodes.map((n) => n.id).sort()[0])`);
    await go('#/memory/' + id, `!!document.querySelector('.mem-r-title')`);
    await shoot('opened-note', 1200);
  }
}

async function thePreferences(c) {
  const { h, E, shoot, go, section, want } = c;
  if (want('preferences')) {
    await go('#/usage', section('usage'));
    await E(`window.dispatchEvent(new Event('argus:preferences'))`);
    await h.until(`!!document.querySelector('#preferences[open]')`, 3000);
    await shoot('preferences');
    await E(`document.getElementById('preferences').close()`);
  }
}

async function theRefresh(c) {
  const { h, E, shoot, go, section, want } = c;
  if (want('refreshing')) {
    await go('#/usage', section('usage'));
    await h.page('Network.emulateNetworkConditions', { offline: false, latency: 3000, downloadThroughput: -1, uploadThroughput: -1 });
    await E(`window.dispatchEvent(new Event('argus:refresh'))`);
    await shoot('refreshing', 700);
    await h.page('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await h.until(`document.getElementById('tb-refresh').getAttribute('aria-busy') === 'false'`, 15000);
  }
}

async function theUnreadablePages(c) {
  const { h, E, shoot, go, section, want } = c;
  if (want('unreadable')) {
    const pages = ['usage', 'system', 'memory', 'agents', 'containers', 'pr-previews'];
    for (const [w, ht] of SIZES) {
      c.size = w + 'x' + ht;
      await h.viewport(w, ht);
      for (const id of pages) {
        await go('#/' + id, section(id));
      }
      await go('#/usage', section('usage'));
      await h.page('Network.setBlockedURLs', { urls: ['*/api/*'] });
      await E(`window.dispatchEvent(new Event('argus:refresh'))`);
      await h.until(`document.getElementById('tb-refresh').dataset.failed === 'true'`, 15000);
      for (const id of pages) {
        await go('#/' + id, section(id));
        await shoot('unreadable-' + id, 700);
      }
      await h.page('Network.setBlockedURLs', { urls: [] });
      await E(`window.dispatchEvent(new Event('argus:refresh'))`);
      await h.until(`document.getElementById('tb-refresh').dataset.failed === 'false'`, 15000);
    }
  }
}

Harness.main(async (h) => {
  const E = (x) => h.evaluate(x);
  const sock = path.join(sockDir, 'colima.sock');
  const fake = await runtime(sock);
  try {
    const bin = h.build();
    const cfg = h.writeConfig('bar', {
      version: 1,
      source: { kind: 'demo' },
      logo: { outfits: true },
      containers: { socket: sock, stacks: { enabled: true, dir: path.join(sockDir, 'stacks') } },
      bots: [
        { id: 'keeper', name: 'Keeper' },
        { id: 'scribe', name: 'Scribe', parent: 'keeper' },
      ],
    });
    const srv = await h.serve(bin, ['-config', cfg], 0, { DOCKER_HOST: '' });
    await h.browser();
    await h.page('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('agent-monitor.look', '"${LOOK}"')` });
    await h.viewport(...SIZES[0]);
    if (!(await h.load(srv.base))) throw new Error('the page did not load: ' + h.problems.join(' / '));
    await h.page('Network.enable');

    const c = { h, E, size: '' };
    const shoot = async (name, wait = 500) => {
      await sleep(wait);
      const facts = await E(FACTS);
      await h.shot(name + '-' + c.size);
      if (h.opts.out) appendFileSync(path.join(h.opts.out, 'bar.jsonl'), JSON.stringify({ page: name, size: c.size, ...facts }) + '\n');
    };
    const go = async (hash, ready) => {
      await E(`location.hash = '${hash}'`);
      if (!(await h.until(ready, 12000))) console.log('did not open: ' + c.size + ' ' + hash);
      await sleep(600);
    };
    const section = (id) => `document.body.dataset.section === '${id}'`;
    const doc = (kind) => `!!document.querySelector('.dc[data-kind="${kind}"] .dc-scroll:not(.is-part)')`;
    const back = (page) => `!!document.querySelector('.section-head[data-page="${page}"] .page-back:not([hidden])')`;
    const want = (name) => !ONLY || ONLY.some((o) => name.startsWith(o));

    Object.assign(c, { shoot, go, section, doc, back, want });
    for (const [w, ht] of SIZES) {
      c.size = w + 'x' + ht;
      await h.viewport(w, ht);

      await thePages(c);
      await theOpenedDocuments(c);
      await theContainerLog(c);
      await theStack(c);
      await thePullRequest(c);
      await theNote(c);
      await thePreferences(c);
      await theRefresh(c);
    }

    // Last, for the server goes away: every page as it then stands.
    await theUnreadablePages(c);
    if (h.problems.length) console.log('problems in the page (' + h.problems.length + '): ' + h.problems.slice(0, 3).join(' / '));
  } finally {
    fake.closeAllConnections();
    fake.close();
    rmSync(sockDir, { recursive: true, force: true });
  }
});
