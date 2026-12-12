// Package marketplace is an analyzers test fixture for jsonGuard allowlisting.
package marketplace

import "encoding/json"

// EncodeFixture calls encoding/json from the allowlisted marketplace package.
func EncodeFixture(v any) ([]byte, error) {
	return json.Marshal(v)
}
