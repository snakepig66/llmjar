// Package foo is an analyzers test fixture for jsonGuard allowlisting.
package foo

import (
	"encoding/json"
	"io"
)

// DecodeFixture calls encoding/json from the allowlisted pkg tree.
func DecodeFixture(r io.Reader, v any) error {
	return json.NewDecoder(r).Decode(v)
}
