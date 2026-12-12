// Package common is an analyzers test fixture for jsonGuard allowlisting.
package common

import "encoding/json"

// MarshalFixture calls encoding/json from the allowlisted common package.
func MarshalFixture(v any) ([]byte, error) {
	return json.Marshal(v)
}

// UnmarshalFixture calls encoding/json from the allowlisted common package.
func UnmarshalFixture(data []byte, v any) error {
	return json.Unmarshal(data, v)
}
