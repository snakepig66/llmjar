// Package x is an analyzers test fixture for jsonGuard allowlisting (wire
// codec packages) and for layerGuard imports.
package x

import (
	"encoding/json"
	"io"
)

// EncodeFixture calls encoding/json from the allowlisted relay/channel tree.
func EncodeFixture(w io.Writer, v any) error {
	return json.NewEncoder(w).Encode(v)
}
