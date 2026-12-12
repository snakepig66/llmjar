// Package middleware is an analyzers test fixture for jsonGuard.
package middleware

import stdjson "encoding/json"

// EncodeFixture calls an aliased encoding/json Marshal directly.
func EncodeFixture(v any) ([]byte, error) {
	return stdjson.Marshal(v) // want `direct encoding/json.Marshal call`
}
