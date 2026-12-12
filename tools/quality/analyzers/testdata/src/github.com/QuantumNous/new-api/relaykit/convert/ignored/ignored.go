// Package ignored is an analyzers test fixture: relaykit packages must be
// ignored by the host-only jsonGuard analyzer.
package ignored

import "encoding/json"

// EncodeFixture calls encoding/json from the relaykit module.
func EncodeFixture(v any) ([]byte, error) {
	return json.Marshal(v)
}
