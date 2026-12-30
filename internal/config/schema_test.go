package config

import "testing"

func TestGoldenSchema(t *testing.T) {
	golden(t, "schema.golden", string(SchemaJSON()))
}
