// The task's file as its page shows it. Some of its sections are written from
// what the cards of the page are drawn from: such a section is left out when a
// card shows every line of it, and otherwise stays, in words and local time.
// Raw shows the file as it is.

import { ms, when } from '../app/util.js';
import { splitFrontMatter } from './markdown.js';
import { REVIEW, reviewKey, statusKey, statusInfo, STATE_WORD, noteWords, yesText } from './common.js';

/**
 * A word with its first letter in upper case.
 * @param {string | null | undefined} w
 */
export const capital = (w) => String(w || '').replace(/^./, (c) => c.toUpperCase());

// Every time written as a code, in the clock of this page.
const ISO = /\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)/g;
/**
 * A text with every time written as a code shown in the clock of this page.
 * @param {string} text
 */
const localTimes = (text) => String(text).replace(ISO, (iso) => when(iso) || iso);

/**
 * What wakes a waiting task, without the name of its form.
 * @param {string | null | undefined} wake
 */
export const wakeWords = (wake) =>
  localTimes(
    String(wake || '')
      .replace(/^date:\s*/, '')
      .replace(/^url:\s*/, '')
      .replace(/^gh-pr:\s*([^#]+#\d+)(?::(\w+))?$/, (all, pr, on) => 'pull request ' + pr + (on ? ' ' + on : '')),
  );

/**
 * A review's verdict code as words.
 * @param {string | null | undefined} verdict
 */
export const verdictWords = (verdict) =>
  capital(
    String(verdict || '')
      .toLowerCase()
      .replace(/_/g, ' '),
  );
// A badge's word. One not known here keeps its own words, unless they would
// begin like a verified one.
const badgeName = (code) => {
  const known = REVIEW[reviewKey(code)];
  if (known) return known.word;
  return /^verif/i.test(code) ? 'Unknown' : verdictWords(code);
};

// A line of a task's history in words: the states it moved between and the
// priority are written there as the codes they are. The rest stays as said.
const STATES = 'planned|active|waiting|needs_owner|done|cancelled';
const MOVE = new RegExp('(^|; )(?:state )?(' + STATES + ') (?:->|to) (' + STATES + ')\\b', 'g');
const stateWords = (code) => (STATE_WORD[code] || code).toLowerCase();
/**
 * A line of a task's history in words.
 * @param {string | null | undefined} change
 */
export const changeWords = (change) =>
  capital(
    String(change || '')
      .replace(MOVE, (all, lead, from, to) => lead + (lead ? stateWords(from) : capital(stateWords(from))) + ' to ' + stateWords(to))
      .replace(/^created,? (?:state )?(?=planned\b|active\b)/, 'created, ')
      .replace(/^priority (urgent|important|routine)\b/, (all, p) => 'priority ' + capital(p))
      .replace(/(accepted as edited by hand )\((needs_owner)\)/, (all, lead, code) => lead + '(' + stateWords(code) + ')'),
  );

/**
 * Each line of a Markdown text with the level of the heading it is (0: none); a
 * line inside a fenced block is never one.
 * @param {string | null | undefined} text
 */
export function outline(text) {
  let open = false;
  return splitFrontMatter(text || '')
    .body.split('\n')
    .map((line) => {
      const fence = /^\s*(```|~~~)/.test(line);
      const mark = !open && !fence && /^(#{1,6})\s/.exec(line);
      const row = { line, level: mark ? mark[1].length : 0, code: open || fence, name: mark ? line.slice(mark[0].length).trim() : '' };
      if (fence) open = !open;
      return row;
    });
}

/**
 * Where the section that starts at `from` ends: at the next heading of its
 * level or above. No other line ends one.
 * @param {ReturnType<typeof outline>} rows
 * @param {number} from
 * @param {number} level
 */
export function sectionEnd(rows, from, level) {
  let i = from + 1;
  while (i < rows.length && !(rows[i].level && rows[i].level <= level)) i++;
  return i;
}

const flat = (s) =>
  String(s == null ? '' : s)
    .replace(/\s+/g, ' ')
    .trim();
// The file puts a text on one line and cuts a long one, ending it with "…";
// the card has it whole.
function says(shown, written) {
  const have = flat(shown);
  const want = flat(written);
  if (!want) return false;
  return want.endsWith('…') ? have.startsWith(want.slice(0, -1)) : have === want;
}
const sameTime = (a, b) => ms(a) === ms(b);
// Is a line of the file the note its review's card says? The file's copy may
// lack a part of it, such as who reviewed.
function isNote(note, line) {
  if (!line.startsWith('- ')) return false;
  const parts = flat(note).split('; ');
  return (
    says(note, line.slice(2)) ||
    flat(line.slice(2))
      .split('; ')
      .every((p) => parts.includes(p))
  );
}
// A criterion with a line break is written as a quoted string.
function unquoted(text) {
  if (!text.startsWith('json:')) return text;
  try {
    return String(JSON.parse(text.slice(5)));
  } catch {
    return text;
  }
}

// Whether a model written in the file, "-" for none, is the card's.
const sameModel = (written, model) => (written === '-' ? !model : model === written);

const RUN = /^- (J-\d+) (\S+) ([^/\s]+)\/(\S+) (\w+)(?: (\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d)))?(?:: (.*))?$/;
const VERDICT = /^- (?:(R-\d+): )?([A-Z_]+) by ([^/\s]+)\/(\S+) at (\S+)$/;
const HISTORY = /^- (\S+) ([^:]+): ?(.*)$/;
const WHY = /^- why you are asked: ([a-z-]+)(?: \(you said: "(.*?)"\))?(?: \((?:your yes for|not covered): (.*)\))?$/;

// Whether the timeline's step of this job says all of a run's line.
function runIs(/** @type {RegExpExecArray} */ found, s) {
  const [, , kind, agent, model, status, started, note] = found;
  return (
    s.kind === kind &&
    s.agent === agent &&
    sameModel(model, s.model) &&
    s.status === status &&
    statusKey(status) === status &&
    (!started || sameTime(s.started, started)) &&
    (!note || says(s.cause || s.last_note, note))
  );
}

// For each section that has a card: whether the page has the card ('card'),
// whether the card shows one line of it ('shows', made anew for each section,
// as a line may speak of the one before), and how a line reads where the
// section stays ('words').
const SECTIONS = {
  'Needs you': {
    card: (c) => c.question,
    shows:
      ({ question: q }) =>
      (line) => {
        let m;
        if (line.startsWith('> ')) return says(q.question, line.slice(2));
        if ((m = WHY.exec(line))) return m[1] === q.reason && [m[2], m[3]].every((x) => x === undefined || says(q.quote || q.about, x));
        if ((m = /^- option: (.*)$/.exec(line))) return (q.options || []).some((o) => says(o, m[1]));
        if ((m = /^- recommendation: (.*)$/.exec(line))) return says(q.recommendation, m[1]);
        return false;
      },
    words: (line, c) =>
      noteWords(line).replace(
        /^(> |- option: |- recommendation: )(.*)$/,
        (all, lead, text) => lead + yesText(text, c.question && c.question.reason),
      ),
  },
  Waiting: {
    card: (c) => c.waiting,
    shows:
      ({ waiting: w }) =>
      (line) => {
        let m;
        if ((m = /^- wakes on: (.*)$/.exec(line))) return says(w.wake, m[1]);
        if ((m = /^- since: (.*)$/.exec(line))) return sameTime(w.since, m[1]);
        if ((m = /^- ([^:]+): (.*)$/.exec(line))) return m[1] === w.kind && says(w.detail, m[2]);
        return false;
      },
    words: (line) =>
      line
        .replace(/^- wakes on: (.*)$/, (all, wake) => '- wakes on: ' + wakeWords(wake))
        .replace(/^- (?!wakes on|since)([a-z][a-z-]*): /, (all, kind) => '- ' + capital(kind) + ': '),
  },
  Runs: {
    card: (c) => c.steps.length,
    shows:
      ({ steps }) =>
      (line) => {
        const m = RUN.exec(line);
        const s = m && steps.find((x) => x.job === m[1]);
        return !!s && runIs(m, s);
      },
    words: (line) =>
      line.replace(
        RUN,
        (all, job, kind, agent, model, status, started, note) =>
          '- ' +
          [job, kind, model === '-' ? '' : model, agent, statusKey(status) === status ? statusInfo(status).word : status, started]
            .filter(Boolean)
            .join(' · ') +
          (note ? ': ' + note : ''),
      ),
  },
  Review: {
    card: (c) => c.receipt,
    // The card says the note whatever else it shows, so the file never does.
    twice:
      ({ note }) =>
      (line) =>
        isNote(note, line),
    shows:
      ({ receipt: r, review }) =>
      (line) => {
        let m;
        if ((m = /^- badge: (\S+)$/.exec(line))) return !!REVIEW[reviewKey(m[1])] && reviewKey(r) === reviewKey(m[1]);
        if (!(m = VERDICT.exec(line))) return false;
        return (
          (!m[1] || m[1] === review) &&
          r.verdict === m[2] &&
          r.reviewer_family === m[3] &&
          (m[4] === '-' ? !r.reviewer_model : r.reviewer_model === m[4]) &&
          sameTime(r.created_at, m[5])
        );
      },
    words: (line) =>
      line
        .replace(/^- badge: (\S+)$/, (all, code) => '- Badge: ' + badgeName(code))
        .replace(
          VERDICT,
          (all, id, verdict, family, model, at) =>
            '- ' +
            (id ? id + ': ' : '') +
            verdictWords(verdict) +
            ' by ' +
            [family, model === '-' ? '' : model].filter(Boolean).join(' · ') +
            ', ' +
            at,
        )
        // The command that shows an unfinished review is for the file's reader.
        .replace(/^(- R-\d+ .*?) \(`asys review show R-\d+`\)$/, '$1'),
  },
  'Done means': {
    card: (c) => c.means.length,
    shows: ({ means }) => {
      let item = /** @type {any} */ (null); // the one of `means` under way
      return (line) => {
        let m;
        if ((m = /^- \[([ x])\] (.*)$/.exec(line))) {
          item = means.find((x) => !!x.met === (m[1] === 'x') && says(x.text, unquoted(m[2]))) || null;
          return !!item;
        }
        m = /^\s+(?:- )?evidence: (.*)$/.exec(line);
        return !!m && !!item && says(item.evidence, unquoted(m[1]));
      };
    },
    words: (line) => line.replace(/^(- \[[ x]\] |\s+(?:- )?evidence: )(json:.*)$/, (all, lead, text) => lead + flat(unquoted(text))),
  },
  History: {
    card: (c) => c.history.length,
    shows:
      ({ history }) =>
      (line) => {
        const m = HISTORY.exec(line);
        return !!m && history.some((e) => sameTime(e.ts, m[1]) && e.actor === m[2] && flat(e.change) === flat(m[3]));
      },
    words: (line) => line.replace(HISTORY, (all, ts, actor, change) => '- ' + ts + ' · ' + actor + ': ' + changeWords(change)),
  },
};

/**
 * The body of a task's file without the sections its page's cards show whole.
 * A section that stays leaves out what a card says 'twice' whatever it shows of
 * the rest.
 * @param {string} body
 * @param {Record<string, any>} cards what each card is drawn from: the question,
 *   the waiting, the steps of the timeline, the receipt, its review's id and
 *   note, the criteria and the history lines listed
 */
export function shownFile(body, cards) {
  const rows = outline(body);
  const out = [];
  for (let i = 0; i < rows.length;) {
    const r = rows[i];
    const part = r.level === 2 && Object.hasOwn(SECTIONS, r.name) && SECTIONS[r.name];
    if (!part) {
      out.push(r.line);
      i++;
      continue;
    }
    const end = sectionEnd(rows, i, 2);
    const all = rows.slice(i + 1, end).map((x) => x.line);
    const twice = part.twice ? part.twice(cards) : () => false;
    const lines = all.filter((l) => !twice(l));
    const emptied = lines.length < all.length && !lines.some((l) => l.trim());
    if (!emptied && (!part.card(cards) || !lines.filter((l) => l.trim()).every(part.shows(cards)))) {
      out.push(r.line, ...lines.map((l) => localTimes(part.words(l, cards))));
    }
    i = end;
  }
  return out.join('\n');
}
