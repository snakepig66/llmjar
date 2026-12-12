// Package guardbad is an analyzers test fixture for moduleBoundary and for the
// host-only jsonGuard (relaykit packages are ignored by jsonGuard).
package guardbad

import (
	"encoding/json"

	_ "github.com/QuantumNous/new-api/common"            // want `module boundary violation: packages under relaykit must not import github.com/QuantumNous/new-api/common`
	_ "github.com/QuantumNous/new-api/tokenkit/tiktoken" // want `module boundary violation: packages under relaykit must not import github.com/QuantumNous/new-api/tokenkit/tiktoken`
)

// EncodeFixture calls encoding/json but lives in relaykit, so jsonGuard must
// not report it.
func EncodeFixture(v any) ([]byte, error) {
	return json.Marshal(v)
}
