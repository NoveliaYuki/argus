#!/usr/bin/env node
// The floors of the Memory map and their names, on the program's INVENTED demo notes and notes made up here.
//
//   node test/browser/memory3d-dates.mjs [--out DIR] [--chrome PATH] [--theme light]
//
// It checks that no floor says a date its notes do not have: ordinary dates stand on floors of a day, a week or a
// month of their own, what is older than the axis on one floor "Earlier" and what is later on one "Later"; never
// more than 120 floors; mistaken dates cost no time; the floors are named again after midnight; "Earlier" and
// "Later" are named on the picture, no name over another; and the date presets count back from today.

import { Harness, sleep } from './lib/harness.mjs';

const MOST_FLOORS = 120;
// Mistaken dates far off may make the map take this many times as long as the ordinary notes take in the same run:
// an axis stretched to them took hundreds of times as long, and a busy machine slows both alike.
const SLOWER_MOST = 30;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

async function openTheMemoryPage(ctx) {
  const { h } = ctx;
  const E = (x) => h.evaluate(x);
  const bin = h.build();
  const themeName = h.opts.theme || 'dark';
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  await h.browser({ ready: false });
  await h.viewport(1512, 982);
  const M = `document.querySelector('.mem-c3')._mem3`;
  const idle = () => h.until(`${M}.probe().idle`, 5000);
  await h.page('Page.navigate', { url: srv.base + '#/memory' });
  h.check(
    'the Memory page opens with the map',
    await h.until(
      `!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.mem-c3') && ${M}.probe().notes > 0`,
      20000,
    ),
  );
  await sleep(600);
  await idle();
  const served = await E(`fetch('/api/v3/memory/graph').then((r) => r.json()).then((g) => g.nodes.map((n) => n.date))`);
  Object.assign(ctx, { E, themeName, M, idle, served });
}

// Days, on this computer's calendar as the map counts them.
async function theCalendar(ctx) {
  const { E } = ctx;
  ctx.today = await E(`import('/v3/memory/common.js').then((c) => c.todayNumber())`);
  const iso = (n) => new Date(n * 86400000).toISOString().slice(0, 10);
  const num = (s) => Date.parse(s + 'T00:00:00Z') / 86400000;
  const ago = (days) => iso(ctx.today - days);
  const words = (s) => `${Number(s.slice(8, 10))} ${MONTHS[Number(s.slice(5, 7)) - 1]} ${s.slice(0, 4)}`;
  const weekOf = (n) => Math.floor((n + 3) / 7);
  // What the floor of a date is called when floors are days, weeks or months.
  const day = (s) => words(s) + (num(s) === ctx.today ? ' · today' : '');
  const week = (s) => {
    if (weekOf(num(s)) === weekOf(ctx.today)) return 'This week';
    const monday = iso(weekOf(num(s)) * 7 - 3);
    return 'Week of ' + (monday.slice(0, 4) === iso(ctx.today).slice(0, 4) ? words(monday).slice(0, -5) : words(monday));
  };
  const month = (s) => (s.slice(0, 7) === iso(ctx.today).slice(0, 7) ? 'This month' : words(s).replace(/^\d+ /, ''));
  // Does the floor called `name` say nothing its date does not have? "Earlier" and "Later" say no date.
  const truthful = (s, name) =>
    name === 'Earlier' ||
    (Number.isFinite(num(s)) && (name === 'Later' ? num(s) > ctx.today + 31 : [day(s), week(s), month(s)].includes(name)));
  Object.assign(ctx, { iso, ago, day, week, month, truthful });
}

function theFloorHelpers(ctx) {
  const { h, E, M, served, truthful } = ctx;
  // Puts the served notes (unless `alone`) and one copy of a served note for each date in `dates` on the page's map,
  // and draws it from the front and turned. Tells the time, the floors and the floor every note stands on.
  const draw = (dates, alone) =>
    E(`(async () => {
    const g = await (await fetch('/api/v3/memory/graph')).json(), m = ${M};
    const extra = ${JSON.stringify(dates)}.map((date, i) => ({ ...g.nodes[0], id: 'invented-date-' + i, title: 'Invented date ' + i, date }));
    const served = ${alone} ? [] : g.nodes;
    const flush = () => document.querySelector('.mem-c3-canvas').getContext('2d').getImageData(0, 0, 1, 1);
    const t0 = performance.now();
    m.setData([...served, ...extra], ${alone} ? [] : g.edges || []);
    m.redraw(); m.orbit(0.6, 0.1); m.redraw(); flush();
    const ms = performance.now() - t0;
    m.fit(false); m.redraw();
    const levels = m.levels(), floors = m.floors(), at = (n) => floors[levels.findIndex((y) => Math.abs(y - m.itemPoint(n.id)[1]) < 1e-6)];
    return { ms, floors, served: served.map(at), extra: extra.map(at) };
  })()`);
  const put = async (what, dates, alone = false) => {
    const got = await draw(dates, alone);
    console.log(`  ${what}: ${got.floors.length} floors`);
    const all = [...(alone ? [] : served), ...dates],
      on = [...got.served, ...got.extra];
    const wrong = all.map((s, i) => [s, on[i]]).filter(([s, name]) => !name || !truthful(s, name));
    h.check(
      `${what}: at most ${MOST_FLOORS} floors, and no note on one that says another date`,
      got.floors.length <= MOST_FLOORS && wrong.length === 0,
      JSON.stringify([got.floors.length, wrong.slice(0, 4)]),
    );
    return got;
  };
  const same = (a, b) => a.join('|') === b.join('|');
  const exact = async (what, dates, floors, on) => {
    const got = await put(what, dates, true);
    h.check(
      `${what}: the floors and the notes on them are named by their dates`,
      same(got.floors, floors) && same(got.extra, on),
      JSON.stringify([got.floors, got.extra, on]),
    );
    return got;
  };
  Object.assign(ctx, { draw, put, same, exact });
}

// The names on the picture, from the front and turned: "Earlier" and "Later" are said when there is such a floor,
// no name lies over another and every one is whole inside the map.
function thePictureHelpers(ctx) {
  const { h, E, themeName, M, idle } = ctx;
  const named = (floors) =>
    E(`(() => { const m = ${M}; m.redraw(); const ls = m.labels(), c = document.querySelector('.mem-c3-canvas').getBoundingClientRect();
    const meet = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    return { missing: ${JSON.stringify(floors)}.filter((f) => (f === 'Earlier' || f === 'Later') && !ls.some((l) => l.role === 'date' && l.text === f)),
      over: ls.flatMap((a, i) => ls.slice(i + 1).filter((b) => meet(a.box, b.box)).map((b) => a.text + ' / ' + b.text)),
      cut: ls.filter((l) => l.box.x < 0 || l.box.y < 0 || l.box.x + l.box.w > c.width || l.box.y + l.box.h > c.height).map((l) => l.text),
      dates: ls.filter((l) => l.role === 'date').length }; })()`);
  const look = async (name, floors) => {
    for (const side of ['front', 'turned']) {
      if (side === 'turned') await E(`(${M}.orbit(0.9, 0.15), ${M}.redraw())`);
      await idle();
      const got = await named(floors);
      h.check(
        `${name}, ${side}: the dates are named, "Earlier" and "Later" among them, whole and apart`,
        got.dates >= 1 && got.missing.length === 0 && got.over.length === 0 && got.cut.length === 0,
        JSON.stringify(got),
      );
      await h.shot(`memory-dates-${name}-${side}-${themeName}`);
    }
    await E(`(${M}.fit(false), ${M}.redraw())`);
  };
  Object.assign(ctx, { named, look });
}

// the least of three draws: another program may have had the machine for a moment
async function theOrdinaryNotes(ctx) {
  const { h, draw, put, look } = ctx;
  const quickest = async (dates) => Math.min((await draw(dates, false)).ms, (await draw(dates, false)).ms, (await draw(dates, false)).ms);
  const usualMs = await quickest([]);
  const usual = await put('the ordinary notes', []);
  h.check(
    'the ordinary notes stand on floors of their own dates, with neither "Earlier" nor "Later"',
    new Set(usual.served).size >= 2 && !usual.floors.includes('Earlier') && !usual.floors.includes('Later'),
    JSON.stringify(usual.floors),
  );
  await look('ordinary', usual.floors);
  Object.assign(ctx, { quickest, usualMs, usual });
}

// The dated floors that are named are every floor, or every second, third ... of them, today's among them, at
// every size of the map, with the two panels open and folded.
async function oneEvenStep(ctx) {
  const { h, E, M, idle } = ctx;
  const stepped = () =>
    E(`(() => { const m = ${M}; m.redraw(); const levels = m.levels(), floors = m.floors();
    const at = m.labels().filter((l) => l.role === 'date' && l.text !== 'Earlier' && l.text !== 'Later').map((l) => levels.findIndex((y) => Math.abs(y - l.anchor[1]) < 1e-6)).sort((a, b) => a - b);
    return { at, now: floors.findIndex((f) => f === 'This week' || f === 'This month' || f.endsWith('· today')) }; })()`);
  for (const [w, t] of [
    [1100, 720],
    [1440, 900],
    [1900, 1000],
  ]) {
    await h.viewport(w, t);
    for (const panels of ['open', 'folded']) {
      if (panels === 'folded')
        await E(
          `(document.querySelector('.mem-collapse').click(), [...document.querySelectorAll('.mem-sidebar-btn')].find((b) => !b.hidden && b.title === 'Hide the reader').click())`,
        );
      await sleep(700);
      await idle();
      const got = await stepped();
      const gaps = new Set(got.at.slice(1).map((i, k) => i - got.at[k]));
      h.check(
        `${w}x${t}, panels ${panels}: the dates are named at one even step, today's floor among them`,
        got.at.length >= 3 && gaps.size === 1 && got.at.includes(got.now),
        JSON.stringify(got),
      );
    }
    await E(`(localStorage.clear(), location.reload())`);
    await h.until(
      `!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.mem-c3') && ${M}.probe().notes > 0`,
      20000,
    );
    await sleep(500);
  }
  await h.viewport(1512, 982);
  await sleep(700);
  await idle();
}

async function aFewMistakenDates(ctx) {
  const { h, ago, put, same, look, quickest, usualMs, usual } = ctx;
  const mistakes = [
    ['a note dated 2999', ['2999-01-01'], ['Later']],
    ['a note dated 1970', ['1970-01-01'], ['Earlier']],
    ['a note dated in the year 1', ['0001-01-01'], ['Earlier']],
    ['notes with no readable date', ['', 'some day', '2026-02-31'], ['Earlier', 'Earlier', 'Earlier']],
    ['one old note among them', [ago(1100)], ['Earlier']],
    [
      'all of them together',
      ['2999-01-01', '9999-12-31', '1970-01-01', '0001-01-01', '', 'some day'],
      ['Later', 'Later', 'Earlier', 'Earlier', 'Earlier', 'Earlier'],
    ],
  ];
  let mistaken;
  for (const [what, dates, on] of mistakes) {
    mistaken = await put(what, dates);
    const floors = [...(on.includes('Earlier') ? ['Earlier'] : []), ...usual.floors, ...(on.includes('Later') ? ['Later'] : [])];
    h.check(
      `${what}: every ordinary note keeps its floor, the others stand on ${[...new Set(on)].join(' and ')}`,
      same(mistaken.floors, floors) && same(mistaken.served, usual.served) && same(mistaken.extra, on),
      JSON.stringify([mistaken.floors, mistaken.extra]),
    );
  }
  await look('mistaken', mistaken.floors);
  const farMs = await quickest(/** @type {(typeof mistakes)[number]} */ (mistakes.at(-1))[1]);
  h.check(
    `dates far off are drawn in no more than ${SLOWER_MOST} times the time of the ordinary notes`,
    farMs <= SLOWER_MOST * usualMs,
    `${Math.round(farMs)} ms, ordinary ${Math.round(usualMs)} ms`,
  );
}

async function everythingOld(ctx) {
  const { h, ago, day, week, put, same, exact } = ctx;
  const oldDays = [ago(1003), ago(1001), ago(1000)];
  await exact(
    'everything old, days apart',
    oldDays,
    [3, 2, 1, 0].map((i) => day(ago(1000 + i))),
    oldDays.map(day),
  );
  const oldWeeks = [ago(1100), ago(1040), ago(1000)];
  const old = await put('everything old, weeks apart', oldWeeks, true);
  h.check(
    'everything old: weeks of their own dates up to the newest note, not to today',
    same(old.extra, oldWeeks.map(week)) && old.floors[0] === week(oldWeeks[0]) && old.floors.at(-1) === week(oldWeeks[2]),
    JSON.stringify(old.floors),
  );
  await exact('one old note alone', [ago(1100)], [day(ago(1100))], [day(ago(1100))]);
  await exact('one note of the year 1 alone', ['0001-01-01'], ['1 Jan 0001'], ['1 Jan 0001']);
  await exact('only unreadable dates', ['', 'some day'], ['Earlier', day(ago(0))], ['Earlier', 'Earlier']);
  await exact('only dates far ahead', ['2999-01-01'], [day(ago(0)), 'Later'], ['Later']);
}

async function aGapOfOverAYear(ctx) {
  const { h, ago, day, week, put, same, look } = ctx;
  const minority = [ago(0), ago(2), ago(5), ago(8), ago(11), ago(411), ago(412)];
  const gap = await put('a minority before a gap of 400 days', minority, true);
  h.check(
    'a minority before a gap of 400 days stands on "Earlier", the rest on their days',
    same(gap.extra, [...minority.slice(0, 5).map(day), 'Earlier', 'Earlier']) &&
      gap.floors[0] === 'Earlier' &&
      gap.floors[1] === day(ago(11)) &&
      gap.floors.length === 13,
    JSON.stringify(gap.floors),
  );
  await look('gap', gap.floors);
  const kept = await put('a gap of exactly 366 days', [ago(0), ago(366)], true);
  h.check(
    'a gap of 366 days is within the axis',
    !kept.floors.includes('Earlier') && same(kept.extra, [week(ago(0)), week(ago(366))]),
    JSON.stringify(kept.floors.slice(0, 3)),
  );
  const cut = await put('a gap of 367 days', [ago(0), ago(0), ago(367)], true);
  h.check(
    'a gap of 367 days with fewer notes before it ends the axis',
    same(cut.floors, ['Earlier', day(ago(0))]) && same(cut.extra, [day(ago(0)), day(ago(0)), 'Earlier']),
    JSON.stringify(cut.floors),
  );
  const past = Array.from({ length: 20 }, (_, i) => ago(396 + 3 * i));
  const paused = await put('many notes that end 13 months ago and one of today', [...past, ago(0)], true);
  h.check(
    'many notes before a long pause and one of today: each old note stands on a floor of its own date',
    !paused.floors.includes('Earlier') && same(paused.extra, [...past, ago(0)].map(week)),
    JSON.stringify([paused.floors.slice(0, 3), paused.extra.slice(0, 3)]),
  );
}

async function aLittleAhead(ctx) {
  const { h, ago, day, week, put, same, exact, usual } = ctx;
  await exact('today and tomorrow', [ago(0), ago(-1)], [day(ago(0)), day(ago(-1))], [day(ago(0)), day(ago(-1))]);
  await exact(
    'next week',
    [ago(0), ago(-7)],
    Array.from({ length: 8 }, (_, i) => day(ago(-i))),
    [day(ago(0)), day(ago(-7))],
  );
  await exact('31 days ahead and 32', [ago(0), ago(-32)], [day(ago(0)), 'Later'], [day(ago(0)), 'Later']);
  const month31 = await put('31 days ahead', [ago(0), ago(-31)], true);
  h.check(
    'a date 31 days ahead has a floor of its own',
    same(month31.extra, [week(ago(0)), week(ago(-31))]),
    JSON.stringify(month31.floors),
  );
  const ahead = await put('tomorrow and next week among the ordinary notes', [ago(-1), ago(-7)]);
  h.check(
    'tomorrow and next week stand on floors of their dates over the ordinary ones',
    same(ahead.extra, [week(ago(-1)), week(ago(-7))]) && same(ahead.served, usual.served) && ahead.floors.at(-1) === week(ago(-7)),
    JSON.stringify(ahead.floors.slice(-3)),
  );
}

async function halfOfTheNotesMistaken(ctx) {
  const { ago, day, exact } = ctx;
  const real = [0, 1, 2, 3, 4].map(ago);
  await exact(
    'nearly half of the notes dated 1970',
    [...real, ...real.slice(1).map(() => '1970-01-01')],
    ['Earlier', ...[4, 3, 2, 1, 0].map((i) => day(ago(i)))],
    [...real.map(day), ...real.slice(1).map(() => 'Earlier')],
  );
  await exact(
    'half of the notes dated 2999',
    [...real, ...real.map(() => '2999-01-01')],
    [...[4, 3, 2, 1, 0].map((i) => day(ago(i))), 'Later'],
    [...real.map(day), ...real.map(() => 'Later')],
  );
}

async function aLongHistory(ctx) {
  const { h, ago, week, month, put, same, look } = ctx;
  const months = Array.from({ length: 15 }, (_, i) => ago(i * 30));
  const year = await put('a note a month over more than a year', months, true);
  h.check(
    'notes a month apart over more than a year each have a week of their own',
    same(year.extra, months.map(week)) && new Set(year.extra).size === 15 && year.floors[0] === week(months[14]),
    JSON.stringify(year.floors.slice(0, 3)),
  );
  const five = Array.from({ length: 60 }, (_, i) => ago(i * 30));
  const years = await put('five years of notes', five, true);
  h.check(
    'five years of notes stand on floors of their months, from the oldest to this one',
    same(years.extra, five.map(month)) &&
      years.floors[0] === month(five[59]) &&
      years.floors.at(-1) === 'This month' &&
      !years.floors.includes('Earlier'),
    JSON.stringify([years.floors.slice(0, 3), years.floors.slice(-3)]),
  );
  await look('months', years.floors);
  const twenty = Array.from({ length: 41 }, (_, i) => ago(i * 180));
  const long = await put('twenty years of notes with mistakes at both ends', [...twenty, '2999-01-01', 'some day']);
  h.check(
    `twenty years make ${MOST_FLOORS} floors, the oldest months together on "Earlier"`,
    long.floors.length === MOST_FLOORS &&
      long.floors[0] === 'Earlier' &&
      long.floors.at(-1) === 'Later' &&
      long.extra[0] === 'This month' &&
      long.extra[40] === 'Earlier',
    JSON.stringify([long.floors.length, long.floors.slice(0, 3)]),
  );
  await look('most', long.floors);
  Object.assign(ctx, { long });
}

// the height of the table over its width, against what it may be at most (the gaps round "Earlier" and "Later" in it)
async function theNarrowTable(ctx) {
  const { h, E, themeName, M, idle, named, long } = ctx;
  const tall = () => E(`(() => { const m = ${M}, f = m.floor(); return (m.levels().at(-1) - f.y) / (f.x1 - f.x0); })()`);
  const wide = await tall();
  h.check('the table with "Earlier" and "Later" is no taller than 0.68 of its width', wide <= 0.68 + 1e-9, String(wide));
  for (const [w, t] of [
    [1100, 720],
    [412, 915],
  ]) {
    await h.viewport(w, t);
    await sleep(700);
    await idle();
    const got = await named(long.floors);
    h.check(
      `${w}x${t}: with ${MOST_FLOORS} floors "Earlier" and "Later" are named, no name over another`,
      got.missing.length === 0 && got.over.length === 0 && got.cut.length === 0,
      JSON.stringify(got),
    );
    if (w === 412) {
      const got = await tall();
      h.check('the narrow table with "Earlier" and "Later" is no taller than 1.15 of its width', got <= 1.15 + 1e-9, String(got));
    }
    await h.shot(`memory-dates-most-${w}-${themeName}`);
  }
  await h.viewport(1512, 982);
  await sleep(700);
  await idle();
}

async function atMidnight(ctx) {
  const { h, E, M, iso, ago, day, week, put, same } = ctx;
  const night = [ago(0), ago(-1)];
  await put('before midnight', night, true);
  const tomorrow = (on) =>
    E(
      `(() => { if (${on}) { const now = Date.now; window.__now = now; Date.now = () => now() + 86400000; } else Date.now = window.__now; ${M}.newDay(); return [${M}.floors()]; })()`,
    );
  const [after] = await tomorrow(true);
  ctx.today++;
  h.check(
    'after midnight the floor of the new day says today, the one before its date',
    same(after, night.map(day)),
    JSON.stringify(after),
  );
  ctx.today--;
  await tomorrow(false);
  const before = await put('32 days ahead among the ordinary notes', [ago(-32)]);
  const [turned] = await tomorrow(true);
  ctx.today++;
  h.check(
    'after midnight a date that comes within 31 days leaves "Later" for a floor of its own',
    before.floors.at(-1) === 'Later' && !turned.includes('Later') && turned.at(-1) === week(iso(ctx.today + 31)),
    JSON.stringify([before.floors.slice(-2), turned.slice(-2)]),
  );
  ctx.today--;
  await tomorrow(false);
}

async function theDatePresets(ctx) {
  const { h, E, M, ago } = ctx;
  await E(`(${M}.setData([], []), location.reload())`);
  await h.until(
    `!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.mem-c3') && ${M}.probe().notes > 0`,
    20000,
  );
  await sleep(600);
  for (const days of [7, 30]) {
    const from = await E(
      `([...document.querySelectorAll('.mem-f-sec[data-facet="date"] .mem-chipbtn')].find((b) => b.textContent === '${days} days').click(), document.getElementById('mem-f-from').value)`,
    );
    h.check(
      `"${days} days" counts back from today, not from the newest note`,
      from === ago(days - 1),
      JSON.stringify([from, ago(days - 1)]),
    );
  }
}

function noConsoleError(ctx) {
  const { h } = ctx;
  h.check('no console error, exception or CSP violation on the page', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 3)));
}

Harness.main(async (h) => {
  const ctx = { h };
  await openTheMemoryPage(ctx);
  await theCalendar(ctx);
  theFloorHelpers(ctx);
  thePictureHelpers(ctx);
  await theOrdinaryNotes(ctx);
  await oneEvenStep(ctx);
  await aFewMistakenDates(ctx);
  await everythingOld(ctx);
  await aGapOfOverAYear(ctx);
  await aLittleAhead(ctx);
  await halfOfTheNotesMistaken(ctx);
  await aLongHistory(ctx);
  await theNarrowTable(ctx);
  await atMidnight(ctx);
  await theDatePresets(ctx);
  noConsoleError(ctx);
});
