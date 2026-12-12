// Package oauth is an analyzers test fixture for jsonGuard allowlisting.
package oauth

import "encoding/json"

// EncodeFixture calls encoding/json from the allowlisted oauth package.
func EncodeFixture(v any) ([]byte, error) {
	return json.Marshal(v)
}
