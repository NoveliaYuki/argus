//go:build race

package collector

// raceOn: the race detector makes code several times slower, so the time
// budget of a publish is not checked (the allocation budget still is).
const raceOn = true
