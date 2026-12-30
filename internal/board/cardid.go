package board

import "strings"

// A card id is a prefix and a number: "PND-13", "PND-013" and "PND-00013" all
// name the same card, and "PND-1000" comes after "PND-999". The number has
// no digit limit, so it is kept as digits (leading zeros dropped) and never
// converted to a fixed-width integer. How an id is shown is left as the card
// file has it; the helpers here only decide which ids are one card and in
// which order they stand.

// splitCardID cuts an id into its prefix (everything before the last dash)
// and its number, the digits after that dash with the leading zeros dropped
// (at least one digit stays: "000" is "0"). An id that does not end in a dash
// and digits has no number: ok is false and the prefix is the whole id.
func splitCardID(id string) (prefix, number string, ok bool) {
	i := strings.LastIndexByte(id, '-')
	if i < 0 || i == len(id)-1 {
		return id, "", false
	}
	digits := id[i+1:]
	for j := 0; j < len(digits); j++ {
		if digits[j] < '0' || digits[j] > '9' {
			return id, "", false
		}
	}
	digits = strings.TrimLeft(digits, "0")
	if digits == "" {
		digits = "0"
	}
	return id[:i], digits, true
}

// cardKey is the canonical form of an id, PREFIX-<number without leading
// zeros>: the key of a card in every map and lookup. An id with no number is
// its own key.
func cardKey(id string) string {
	prefix, number, ok := splitCardID(id)
	if !ok {
		return id
	}
	return prefix + "-" + number
}

// sameCard says whether two ids name the same card. The prefix is compared
// as written, as card ids always were.
func sameCard(a, b string) bool { return cardKey(a) == cardKey(b) }

// compareCardIDs orders ids by prefix, then by the number inside the id (a
// shorter run of digits is the smaller number, equal lengths compare as
// text), so 99 < 100 < 999 < 1000 < 10000. It returns -1, 0 or 1; two forms of
// one card compare equal.
func compareCardIDs(a, b string) int {
	pa, na, _ := splitCardID(a)
	pb, nb, _ := splitCardID(b)
	switch {
	case pa != pb:
		return strings.Compare(pa, pb)
	case len(na) != len(nb):
		if len(na) < len(nb) {
			return -1
		}
		return 1
	}
	return strings.Compare(na, nb)
}

// cardFileWinners says, for the card files of one project folder (their ids,
// the file names without ".md"), which file is read for each card: while
// both forms of an id exist ("PND-013" and "PND-13"), the plain form is read
// and the other is left out; of forms that are neither plain, the first. The
// result maps a card key to the winning id.
func cardFileWinners(ids []string) map[string]string {
	win := make(map[string]string, len(ids))
	for _, id := range ids {
		key := cardKey(id)
		if cur, ok := win[key]; !ok || (id == key && cur != key) {
			win[key] = id
		}
	}
	return win
}
