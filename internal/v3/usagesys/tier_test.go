package usagesys

import "testing"

func TestAVaultTierIsOneToThreeOrNotKnown(t *testing.T) {
	for _, c := range []struct {
		said any
		tier int
	}{
		{1.0, 1}, {2.0, 2}, {3.0, 3},
		{nil, 0}, {"3", 0}, {2.5, 0}, {0.0, 0}, {4.0, 0}, {-3.0, 0}, {1e300, 0},
		{map[string]any{"tier": 3.0}, 0}, {[]any{3.0}, 0}, {true, 0},
	} {
		v := ParseVault(map[string]any{"pending": []any{map[string]any{"request": "V-1", "tier": c.said}}})
		if len(v.Pending) != 1 || v.Pending[0].Tier != c.tier {
			t.Errorf("tier %#v: %+v, want %d", c.said, v.Pending, c.tier)
		}
	}
}
