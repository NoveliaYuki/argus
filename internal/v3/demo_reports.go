package v3

import "time"

// demoReports are the invented reports of the demo, by the name its results
// and evidence write. A name that is not here is one whose file is gone.
var demoReports = map[string]struct {
	age time.Duration // how long before the start it was written
	md  string
}{
	"reports/index-build-profile.md": {4*time.Hour - 2*time.Minute, `# Where the index build spends its time

Measured on the CI machine with the full corpus, three runs each.

| Stage | Minutes | Share |
| --- | ---: | ---: |
| Read the pages | 6 | 15 % |
| Tokenizer | 28 | 70 % |
| Write the index | 6 | 15 % |

## What follows

- The tokenizer works on one page after the other: four workers would do.
- The write stage we wanted to repair first is not worth it.

Asked for by T-40.
`},
	"reports/index-build-result.md": {3 * time.Hour, `# The index build after the change

The build takes **8 minutes 12 seconds**, from 40 minutes.

1. Four workers share the tokenizer stage.
2. The 120 golden queries answer as before.
3. The build is described in ` + "`docs/search.md`" + `.
`},
	"docs/handbook/retries.md": {9 * time.Hour, `# How retries work

A failed request is sent again after a pause that grows each time.

- The first pause is one second.
- No pause is longer than five minutes.
- After eight tries the job is given up and says so.
`},
}

// demoReport returns an invented report; since is when the demo began.
func demoReport(name string, since time.Time) (report, error) {
	r, ok := demoReports[name]
	if !ok {
		return report{}, errNoReport
	}
	return report{title: titleOf(r.md, name), date: since.Add(-r.age), md: r.md}, nil
}
