package web

import (
	"os"
	"os/exec"
	"testing"
)

// The plain words of the System page, run in Node.
const wordsScript = `
const w = await import('./v3/system/words.js');
const want = (got, exp, what) => { if (got !== exp) throw new Error(what + ': ' + JSON.stringify(got) + ', want ' + JSON.stringify(exp)); };

want(w.sweepWords('died=0 expired=0 notify_held=0 quota=ok woken=0'), 'Quiet', 'nothing to say');
want(w.sweepWords('cleanup_folders=1 cleanup_freed_mb=57 died=0 silent=3 usage_rows=1'),
  '1 folder cleaned up, 57 MB freed, 3 workers silent, 1 usage record read', 'counts with units');
want(w.sweepWords('bytecode=42 disk_free_gb=78.6 event_service_gb=12 trim_freed_mb=282 trim_work_folders=1'),
  '42 Python files compiled, 78.6 GB free on the disk, file service at 12 GB, 282 MB freed, 1 work folder removed', 'what trimming says');
want(w.sweepWords('event_service_failed=OSError trim_caches_in_use=1 trim_errors=3 trim_failed=2 trim_folders_use_unknown=2 trim_temp_incomplete=1'),
  'event service failed: OSError, 1 cache in use and kept, 3 files or folders not removed, 2 cleanup steps failed, 2 work folders kept (use unknown), temporary folders not all seen', 'what trimming could not do');
want(w.sweepWords('trim_caches_use_unknown=1 trim_temp_use_unknown=4 usage_weeks_waiting=2'),
  '1 cache kept (use unknown), 4 temporary folders kept (use unknown), 2 usage weeks waiting', 'what waits');
want(w.sweepWords('brand_new_key=4 other_new=none quota=brake usage_report=1'),
  'brand new key: 4, other new: none, usage brake on, usage report written', 'unknown keys');
want(w.sweepWords('flagged=2 wake_inval…'), '2 tasks flagged …', 'a cut summary');
want(w.sweepWords('usage_report=3'), 'usage report written', 'several usage reports');
want(w.sweepWords('died=0 probe-live_skipped=1 usage-report_skipped=1'), 'probe live skipped, usage report skipped', 'skipped steps');
want(w.sweepWords('reading 7'), 'reading 7', 'a sentence stays');
want(w.sweepWords(''), '', 'no summary');

want(w.causeWords('supervisor gone; last note: '), 'supervisor gone', 'an empty last note');
want(w.causeWords('supervisor gone; last note: ; commits not checked'), 'supervisor gone; commits not checked', 'an empty note in the middle');
want(w.causeWords('supervisor gone; last note: running the checks'), 'supervisor gone; last note: running the checks', 'a written note');
want(w.sharedCauseWords('exit <n>: ran <n> tests in <n>.<n> s (<n> parts, ids <hex>): failed'), 'exit …: ran … tests in … s (… parts, ids …): failed', 'what differs between failures');
want(w.sharedCauseWords('exit <n>: <sys>:<n>: unclosed file'), 'exit …: …: unclosed file', 'two marks in a row');
want(w.sharedCauseWords('swept (died=<n>, silent=<n>)'), 'swept (died: …, silent: …)', 'counts of ours that differ');
want(w.sharedCauseWords('no value for <name>'), 'no value for <name>', 'a word of the text itself');
want(w.sharedCauseWords(''), '', 'no cause');
want(w.sharedCauseWords('could not reach the…'), 'could not reach the…', 'a cause cut short keeps its sign');
want(w.sharedCauseWords('stopped after <n>…'), 'stopped after …', 'a number before the cut');
want(w.causeWords('exit 1:'), 'exit 1', 'an exit code and nothing after its colon');
want(w.causeWords('exit 2: Traceback (most recent call last):'), 'exit 2: Traceback (most recent call last)', 'a heading with nothing under it');
want(w.sharedCauseWords('exit <n>: <sys> said:'), 'exit …: … said', 'a shared cause that ends in a colon');
want(w.causeWords('the check printed:'), 'the check printed', 'a colon with no exit code');
want(w.causeWords(':'), '', 'a colon alone');
const denied = 'exit 1: permission denied on the cache; output:';
want(w.causeWords(denied), 'exit 1: permission denied on the cache; output', 'every clause is kept');
want(w.wholeCauseWords(denied), denied, 'the whole for the tooltip');
want(w.causeWords('exit 1: permission denied on the cache; output: ; last note: '), 'exit 1: permission denied on the cache; output', 'before an empty note');
want(w.causeWords('exit 2: the cache is locked:'), 'exit 2: the cache is locked', 'one clause keeps its words');
want(w.wholeCauseWords('exit 2: the cache is locked:'), 'exit 2: the cache is locked:', 'and keeps its words');
want(w.wholeSharedCauseWords('exit <n>: <sys> said:'), 'exit …: … said:', 'the whole of a shared cause');
want(w.sweepWords('report_notes_expired=10 report_notes_moved=1'), '10 old report notes expired, 1 old report note moved', 'the notes of before');
want(w.sweepWords('report_notes_left=1'), '1 old report note left', 'a note of before that stays');
want(w.causeWords('swept (died=0, silent=2)'), 'swept (silent: 2)', 'counts of ours in brackets');
want(w.causeWords('FAILED (failures=0)'), 'FAILED', 'only zeros');
want(w.causeWords('lost flagged=3 times'), 'lost flagged: 3 times', 'a bare pair of ours');
want(w.causeWords('auto minute: died=1 quota=brake.'), 'auto minute: died: 1 usage brake on.', 'a summary in a line');
want(w.causeWords('the agent ended (exit=0)'), 'the agent ended (exit: 0)', 'an exit status of 0 is kept');
const same = (t) => want(w.causeWords(t), t, 'another text stays');
same('exit 1: FAILED (failures=0, errors=2, skipped=4)');
same('lost retry_count=3 times');
same('GET /jobs?id=42&woken=2 failed');
same('ran with --retries=3 and --flagged=3');
same('gave up, reason=timeout, after an hour');
same('delta=-5 at quota=ok');

const alone = (t, shown, what) => want(w.sharedCauseWords(t), shown, what);
alone('exit <n>: done )', 'exit …: done', 'a bracket without its partner');
alone('exit <n>: ran <n> tests in <n> s (<n> parts, ids <n>)', 'exit …: ran … tests in … s (… parts, ids …)', 'numbers that differ, every word kept');
alone('exit <n>: <sys>: killed', 'exit …: …: killed', 'the only word that says something');
alone('exit <n>: <sys>: timeout', 'exit …: …: timeout', 'another only word');
alone('exit <n>: <sys>:<n> (<n>, <hex>)', 'exit …', 'nothing but what differs');
want(w.causeWords('exit 137: Killed …'), 'exit 137: Killed …', 'a truncation mark takes no word');
want(w.causeWords('exit 1: 12 of 14'), 'exit 1: 12 of 14', 'numbers stay');
want(w.causeWords('J-7 died: exit 1: done )'), 'J-7 died: exit 1: done', 'what stands before the exit stays');
want(w.causeWords('exit 1: the tide gate (north'), 'exit 1: the tide gate (north', 'a bracket in the middle stays');
want(w.causeWords('exit 1: moored ('), 'exit 1: moored', 'a bracket opened at the end');
want(w.wholeCauseWords('exit 1: done )'), 'exit 1: done )', 'the tooltip has the whole');
alone('exit <n>: port <n> is already in use', 'exit …: port … is already in use', 'words that say something stay');

// Causes that differ in a word, by pairs: no two of them may read the same.
const causes = [
  'exit <n>: <sys>: killed', 'exit <n>: <sys>: timeout',
  'exit <n>: done )', 'exit <n>: failed )',
  'exit <n>: ran <n> tests in <n> s (<n> parts)', 'exit <n>: ran <n> checks in <n> s (<n> parts)',
  'exit <n>: <sys>: no', 'exit <n>: <sys>: ok',
  'exit <n>: the harbour lock is held:', 'exit <n>: the harbour lock is gone:',
  'exit <n>: moored; output:', 'exit <n>: moored; stderr:',
  'exit <n>: moored; J-9 sank:', 'exit <n>: moored; J-9 sailed:',
  'exit <n>: <n> <n> ) lantern', 'exit <n>: <n> <n> ) anchor',
  'exit <n>: <path>: é', 'exit <n>: <path>: ü',
  'exit <n>: <n> ropes )', 'exit <n>: <n> sails )',
  'exit <n>: <path> (<hex> full', 'exit <n>: <path> (<hex> torn',
  'exit <n>: <n> buoys adrift [', 'exit <n>: <n> nets adrift [',
  'quay <n>: lamp out', 'quay <n>: lamp lit',
];
const read = causes.map((c) => w.sharedCauseWords(c));
read.forEach((t, i) => want(read.indexOf(t), i, 'two causes read the same: ' + t + ' from ' + causes[i]));

// A line of the log keeps all its clauses.
const line = (t, shown, what) => want(w.lineWords(t), shown, what);
line('sweep exit 0: merged; J-9 exit 1: done )', 'sweep exit 0: merged; J-9 exit 1: done', 'a later failure stays');
line('J-91 died on T-40: exit 1: <n> )', 'J-91 died on T-40: exit 1: <n>', 'only the lone bracket goes');
line('exit 1: permission denied; output:', 'exit 1: permission denied; output:', 'its last clause stays');
line('exit 2: the cache is locked:', 'exit 2: the cache is locked:', 'and its colon');
line('exit 1: …: …', 'exit 1: …: …', 'a line is never cut to its exit code');
line('step one) failed (exit 3)', 'step one) failed (exit 3)', 'paired and early brackets stay');
line('swept (died=0); exit 0: fine', 'swept (died: 0); exit 0: fine', 'a count of zero keeps its words');
line('swept (died=0, silent=2) )', 'swept (died: 0, silent: 2)', 'every count stays');
line('supervisor gone; last note: ; commits not checked', 'supervisor gone; last note: ; commits not checked', 'an empty note stays');
line('; J-91 died; last note:', '; J-91 died; last note:', 'nothing goes at either end');
line('J-91 died (env): time budget exceeded.', 'J-91 died (environment): time budget exceeded.', 'a class reads in words, in lower case');
line('J-91 failed (grader): no result.', 'J-91 failed (grader): no result.', 'after "failed" too');
line('J-91 failed (env_name): set (tool) first.', 'J-91 failed (env_name): set (tool) first.', 'no other bracket is a class');
same('exit 1: no such table (users)');
same('the agent gave up (exit 1: no answer)');
same('step one) failed, no exit code');
const ids = (t, found, what) => want(w.idParts(t).filter((_, i) => i % 2).join(' '), found, what);
ids('J-91 died on T-40, not XT-1 or T-1a', 'J-91 T-40', 'ids stand at the odd places');
ids('(J-91) [T-40], {J-92}: T-41; J-93! "T-42" J-94\'s', 'J-91 T-40 J-92 T-41 J-93 T-42 J-94', 'in brackets and before a mark');
ids('J-91. T-40... done J-92.', 'J-91 T-40 J-92', 'before a full stop');
ids('see runs/T-40/J-91.log and /srv/J-92, J-93/notes', '', 'inside a path');
ids('wrote J-91.log, T-40.md, .J-92 and verdict.J-93', '', 'inside a file name');
want(w.idParts('see J-91, then runs/T-40.').join('|'), 'see |J-91|, then runs/T-40.', 'the text between stays whole');

want(w.partWords('memory probe failing since 2026-03-05 (checks 1, 5); \u0060asys memory probe\u0060 shows the counts'), 'memory probe failing since 2026-03-05', 'no checks, no command');
want(w.partWords('the usage cache is busy'), 'the usage cache is busy', 'a plain text stays');
want(w.partWords('the wake hook \u0060tasks wake\u0060 failed (exit 1)'), 'the wake hook tasks wake failed (exit 1)', 'only the ticks go');

want(w.sweepWords('disk_low=false live_probe_gave_up=0'), 'Quiet', 'a flag that is not set');
want(w.sweepWords('disk_low=true usage_report=failed'), 'disk space low, usage report: failed', 'a flag has its value');
want(w.sweepWords('live_probe_untold=PermissionError'), 'memory probe failure not reported: PermissionError', 'a flag with a reason');
`

func TestPlainWords(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		if os.Getenv("AGENT_MONITOR_NEED_NODE") != "" {
			t.Fatalf("node is required and not installed: %v", err)
		}
		t.Skip("node is not installed")
	}
	cmd := exec.Command(node, "--input-type=module", "-e", wordsScript)
	cmd.Dir = "."
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
}
