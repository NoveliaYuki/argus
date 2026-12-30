package web

import (
	"os"
	"os/exec"
	"testing"
)

// Counted days and weeks are UTC ones; run in Node in a zone east and one west
// of UTC, their spans read in local time and the day an instant is counted in
// does not move.
const timesScript = `
const u = await import('./app/util.js');
const want = (got, exp, what) => { if (got !== exp) throw new Error(what + ': ' + JSON.stringify(got) + ', want ' + JSON.stringify(exp)); };
const [day, week, change] = JSON.parse(process.env.SPANS);

want(u.daySpan('2026-12-20'), day, 'a day');
want(u.localSpan('2026-12-14T00:00:00Z', '2026-12-21T00:00:00Z'), week, 'a week');
want(u.daySpan('2026-03-29'), change, 'a day the clocks change in Europe');
want(u.countedDay('2026-12-23T23:30:00Z'), '2026-12-23', 'late in the day');
want(u.countedDay('2026-12-24T00:30:00Z'), '2026-12-24', 'early in the day');
want(u.countedDay('2026-12-24T00:30:00+02:00'), '2026-12-23', 'written with another zone');
want(u.countedDay('soon'), '', 'no day');
want(u.daySpan('soon'), '', 'no span');
`

func TestCountedDaysSpanLocalTime(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		if os.Getenv("AGENT_MONITOR_NEED_NODE") != "" {
			t.Fatalf("node is required and not installed: %v", err)
		}
		t.Skip("node is not installed")
	}
	for zone, spans := range map[string]string{
		"Europe/Berlin": `["20 Dec 2026 01:00 – 21 Dec 2026 01:00",
			"14 Dec 2026 01:00 – 21 Dec 2026 01:00", "29 Mar 2026 01:00 – 30 Mar 2026 02:00"]`,
		"America/New_York": `["19 Dec 2026 19:00 – 20 Dec 2026 19:00",
			"13 Dec 2026 19:00 – 20 Dec 2026 19:00", "28 Mar 2026 20:00 – 29 Mar 2026 20:00"]`,
	} {
		cmd := exec.Command(node, "--input-type=module", "-e", timesScript)
		cmd.Dir = "."
		cmd.Env = append(os.Environ(), "TZ="+zone, "SPANS="+spans)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Errorf("%s: %v\n%s", zone, err, out)
		}
	}
}
