// Package guardbad is an analyzers test fixture for moduleBoundary.
package guardbad

import (
	_ "github.com/QuantumNous/new-api/common"       // want `module boundary violation: packages under tokenkit must not import github.com/QuantumNous/new-api/common`
	_ "github.com/QuantumNous/new-api/relaykit/dto" // want `module boundary violation: packages under tokenkit must not import github.com/QuantumNous/new-api/relaykit/dto`
)
