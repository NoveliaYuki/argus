package config

import (
	"encoding/json"
	"testing"
)

func BenchmarkParse(b *testing.B) {
	c, ok := Example(ExampleStudio)
	if !ok {
		b.Fatal("no studio example")
	}
	data, err := json.Marshal(c)
	if err != nil {
		b.Fatal(err)
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, err := Parse(data); err != nil {
			b.Fatal(err)
		}
	}
}

// BenchmarkBoxes is what a page's data asks of the settings at a reading.
func BenchmarkBoxes(b *testing.B) {
	c, ok := Example(ExampleStudio)
	if !ok {
		b.Fatal("no studio example")
	}
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		c.EffectiveBoxes()
	}
}
