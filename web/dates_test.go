package web

import (
	"os"
	"os/exec"
	"testing"
)

// Every page writes an instant the one way, in local time. Run in Node.
const datesScript = `
const u = await import('./app/util.js');
const want = (got, exp, what) => { if (got !== exp) throw new Error(what + ': ' + JSON.stringify(got) + ', want ' + JSON.stringify(exp)); };
Date.now = () => new Date(2026, 11, 25, 20, 0).getTime();
const at = (...a) => new Date(...a).toISOString();
want(u.when(at(2026, 11, 25, 18, 32)), '18:32', 'today');
want(u.when(at(2026, 11, 23, 18, 32)), 'Wed 18:32', 'this week');
want(u.when(at(2026, 8, 3, 8, 5)), '3 Sep 08:05', 'earlier this year');
want(u.when(at(2025, 8, 3, 8, 5)), '3 Sep 2025 08:05', 'another year');
want(u.fullWhen(at(2026, 11, 25, 0, 30)), '25 Dec 2026 00:30', 'in full, local');
want(u.fullWhen(''), '', 'no time');
want(u.dateWords('2026-12-25'), '25 Dec 2026', 'a calendar day');
want(u.excerptWords('Oil the hinge'), 'Oil the hinge', 'a short start of a note');
want(u.excerptWords('lamp '.repeat(39) + 'hinge'), 'lamp '.repeat(39).trim() + '…', 'one cut in a word');
want(u.excerptWords('lamp '.repeat(39) + 'oil. '.trim().padStart(5, 'x')), 'lamp '.repeat(39) + 'xoil.', 'one that ends there');
want(u.excerptWords('lamp '.repeat(39) + 'oils'), 'lamp '.repeat(39) + 'oils', 'a whole one a letter shorter');
want(u.excerptWords('lamp '.repeat(50).trim()), 'lamp '.repeat(50).trim(), 'one that was never cut');
want(u.excerptWords('🪔'.repeat(5) + ' ' + 'lamp '.repeat(38) + 'hing'), '🪔'.repeat(5) + ' ' + 'lamp '.repeat(38).trim() + '…', 'signs of two units count once');
want(u.excerptWords('lamp '.repeat(38) + 'the oil. '.padStart(10)), 'lamp '.repeat(38) + 'the oil. '.padStart(10), 'one cut after its last sentence');
`

func TestOneWayOfWritingDates(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		if os.Getenv("AGENT_MONITOR_NEED_NODE") != "" {
			t.Fatalf("node is required and not installed: %v", err)
		}
		t.Skip("node is not installed")
	}
	for _, zone := range []string{"UTC", "Europe/Paris", "Pacific/Auckland"} {
		cmd := exec.Command(node, "--input-type=module", "-e", datesScript)
		cmd.Env = append(os.Environ(), "TZ="+zone)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%s: %v\n%s", zone, err, out)
		}
	}
}
