package demo

import (
	"strconv"
	"time"

	"agentmonitor/internal/model"
)

// The episodes: what happens in one Tick of the invented activity, a method
// per kind.

type span struct {
	bot        string
	start, end time.Time
	activity   string
	said       string
	helpers    []helperSpan
}

// helperSpan is one helper a bot starts while it works: what it does and
// when it runs.
type helperSpan struct {
	job        string
	start, end time.Time
}

type episode struct {
	mails []model.Mail
	spans []span
	haps  []model.Happening
}

// scene is one episode while it is played.
type scene struct {
	episode
	t    *tree
	r    rng // by value, so that an episode costs no allocation for it
	k    int64
	base time.Time
}

// id names the mail of this episode that ends in part.
func (sc *scene) id(part string) string {
	// Joined, not formatted: Read is made of these, once per message.
	return "demo-" + strconv.FormatInt(sc.k, 10) + "-" + part
}

// seconds draws a time of at least low and under low+n seconds.
func (sc *scene) seconds(low, n int) time.Duration {
	return time.Duration(low+sc.r.intn(n)) * time.Second
}

func (sc *scene) happen(at time.Time, bot, kind string) {
	sc.haps = append(sc.haps, model.Happening{Time: at, Bot: bot, Kind: kind})
}

func (d *Demo) episode(k int64, t *tree) episode {
	if len(t.bots) == 0 {
		return episode{}
	}
	sc := &scene{t: t, r: *newRng(d.seed, k, 0x5EED), k: k}
	sc.base = time.Unix(k*int64(Tick/time.Second), 0).Add(time.Duration(sc.r.intn(3000)) * time.Millisecond)
	roll := sc.r.float()
	switch {
	case roll < 0.25 && len(t.boxes) > 0:
		sc.review()
	case roll < 0.50 && len(t.managers) > 0:
		sc.delegation()
	case roll < 0.62 && len(t.bots) > 1:
		sc.question()
	case roll < 0.70 && (roll >= 0.62 || len(t.bots) > 1):
		sc.solo()
	case roll < 0.75 && len(t.loose) > 0:
		sc.looseMail()
	case roll >= 0.75 && roll < 0.80:
		sc.helpedWork()
	}
	return sc.episode
}

// verdict approves, or in one case of five sends back.
func (sc *scene) verdict() string {
	if sc.r.float() < 0.2 {
		return model.VerdictSendBack
	}
	return model.VerdictApprove
}

// review: inside a project box, one bot asks another of the same box for a
// review.
func (sc *scene) review() {
	r, base := &sc.r, sc.base
	box := sc.t.boxes[r.intn(len(sc.t.boxes))]
	i := r.intn(len(box))
	j := (i + 1 + r.intn(len(box)-1)) % len(box)
	w, s := box[i], box[j]
	topic := r.pick(topics)
	id := sc.id("p")
	sc.spans = append(sc.spans, span{bot: w, start: base.Add(-25 * time.Second), end: base, activity: "Writing the change", said: "Change ready for review."})
	sc.mails = append(sc.mails, model.Mail{ID: id, From: w, To: s, Subject: "REVIEW: " + topic, Time: base})
	rs := span{bot: s, start: base.Add(2 * time.Second), activity: "Reviewing a change", said: "Reviewed the change."}
	rs.end = rs.start.Add(sc.seconds(20, 60))
	sc.spans = append(sc.spans, rs)
	reply := model.Mail{ID: sc.id("v"), From: s, To: w, Subject: "Re: REVIEW: " + topic, Time: rs.end, ReplyTo: id}
	reply.Verdict = sc.verdict()
	sc.mails = append(sc.mails, reply)
}

// delegation: a manager hands one of its bots a task, which replies when it
// is done.
func (sc *scene) delegation() {
	r, t, base := &sc.r, sc.t, sc.base
	m := t.managers[r.intn(len(t.managers))]
	kids := t.children[m]
	c := kids[r.intn(len(kids))]
	prefix := "TASK"
	switch {
	case m == t.root && r.float() < 0.5:
		prefix = "ROUTE"
	case r.float() < 0.25:
		prefix = "REVIEW"
	}
	topic := r.pick(topics)
	id := sc.id("a")
	sc.mails = append(sc.mails, model.Mail{ID: id, From: m, To: c, Subject: prefix + ": " + topic, Time: base})
	sc.spans = append(sc.spans, span{bot: m, start: base.Add(-6 * time.Second), end: base, activity: "Planning the next step", said: "Handed the task on."})
	dur := sc.seconds(20, 100)
	s := span{bot: c, start: base.Add(time.Second), activity: r.pick(activities), said: r.pick(sayings)}
	s.end = s.start.Add(dur)
	if dur >= 60*time.Second && r.float() < 0.4 {
		s.helpers = []helperSpan{{job: r.pick(helperJobs), start: s.start.Add(10 * time.Second), end: s.end.Add(-5 * time.Second)}}
	}
	sc.spans = append(sc.spans, s)
	reply := model.Mail{ID: sc.id("b"), From: c, To: m, Subject: "Re: " + prefix + ": " + topic, Time: s.end, ReplyTo: id}
	if prefix == "REVIEW" {
		reply.Verdict = sc.verdict()
	}
	sc.mails = append(sc.mails, reply)
	switch x := r.float(); {
	case x < 0.5:
		sc.happen(s.end, c, model.HappenNote)
	case x < 0.65:
		sc.happen(s.end, c, model.HappenTasks)
	}
}

// question: a bot asks its parent something and gets an answer.
func (sc *scene) question() {
	r, base := &sc.r, sc.base
	var askers []string
	for _, b := range sc.t.bots {
		if b.Parent != "" {
			askers = append(askers, b.ID)
		}
	}
	a := askers[r.intn(len(askers))]
	p := sc.t.parent[a]
	id := sc.id("q")
	sc.mails = append(sc.mails, model.Mail{ID: id, From: a, To: p, Subject: r.pick(questions), Type: model.MailQuestion, Time: base})
	s := span{bot: p, start: base.Add(sc.seconds(5, 35)), activity: "Thinking about a question", said: "Answered the question."}
	s.end = s.start.Add(sc.seconds(15, 45))
	sc.spans = append(sc.spans, s)
	sc.mails = append(sc.mails, model.Mail{ID: sc.id("r"), From: p, To: a, Subject: "Re: question", Time: s.end, ReplyTo: id})
}

// solo: a bot on its own (nobody to send work to) works by itself now and
// then and rests in between.
func (sc *scene) solo() {
	r := &sc.r
	b := sc.t.bots[r.intn(len(sc.t.bots))].ID
	s := span{bot: b, start: sc.base, activity: r.pick(activities), said: r.pick(sayings)}
	s.end = s.start.Add(sc.seconds(20, 70))
	sc.spans = append(sc.spans, s)
	switch x := r.float(); {
	case x < 0.1:
		sc.haps = append(sc.haps, model.Happening{Time: s.end, Bot: b, Kind: model.HappenDeleted, Name: r.pick(deletions)})
	case x < 0.15:
		sc.happen(s.end, b, model.HappenInstructions)
	case x < 0.3:
		sc.happen(s.end, b, model.HappenBugs)
	default:
		sc.happen(s.end, b, model.HappenNote)
	}
}

// looseMail: a loose bot beside the top bot exchanges a little mail with the
// top bot or with one of its few partners, either way round.
func (sc *scene) looseMail() {
	r, t, base := &sc.r, sc.t, sc.base
	l := t.loose[r.intn(len(t.loose))]
	o := t.root
	if f := t.friends[l]; len(f) > 0 && r.float() < 0.5 {
		o = f[r.intn(len(f))]
	}
	from, to := l, o
	if r.float() < 0.5 {
		from, to = o, l
	}
	topic := r.pick(topics)
	id := sc.id("l")
	sc.mails = append(sc.mails, model.Mail{ID: id, From: from, To: to, Subject: "FYI: " + topic, Time: base})
	s := span{bot: to, start: base.Add(3 * time.Second), activity: r.pick(activities), said: r.pick(sayings)}
	s.end = s.start.Add(sc.seconds(10, 30))
	sc.spans = append(sc.spans, s)
	sc.mails = append(sc.mails, model.Mail{ID: sc.id("m"), From: to, To: from, Subject: "Re: FYI: " + topic, Time: s.end, ReplyTo: id})
}

// helpedWork: the top bot (or now and then a loose bot beside it) works on
// its own with up to three short-lived helpers, which are on screen while
// they run: the place of the top bot's helpers.
func (sc *scene) helpedWork() {
	r, t := &sc.r, sc.t
	b := t.root
	if len(t.loose) > 0 && r.float() < 0.4 {
		b = t.loose[r.intn(len(t.loose))]
	}
	s := span{bot: b, start: sc.base, activity: r.pick(activities), said: r.pick(sayings)}
	s.end = s.start.Add(sc.seconds(30, 40))
	for n, i := 1+r.intn(3), 0; i < n; i++ {
		start := s.start.Add(sc.seconds(5+i*7, 4))
		s.helpers = append(s.helpers, helperSpan{job: r.pick(helperJobs), start: start, end: s.end.Add(-sc.seconds(4, 10))})
	}
	sc.spans = append(sc.spans, s)
	if r.float() < 0.5 {
		sc.happen(s.end, b, model.HappenNote)
	}
}
