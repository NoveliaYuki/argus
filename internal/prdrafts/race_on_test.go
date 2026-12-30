//go:build race

package prdrafts

// raceDetector: the tests run with -race, which slows the renderer about
// twenty times; the timing tests then use smaller inputs.
const raceDetector = true
