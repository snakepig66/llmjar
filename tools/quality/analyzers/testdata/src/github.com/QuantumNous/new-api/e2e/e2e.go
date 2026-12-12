// Package e2e is an analyzers test fixture for jsonGuard allowlisting.
package e2e

import "encoding/json"

// EncodeFixture calls encoding/json from the allowlisted e2e package.
func EncodeFixture(v any) ([]byte, error) {
	return json.Marshal(v)
}
