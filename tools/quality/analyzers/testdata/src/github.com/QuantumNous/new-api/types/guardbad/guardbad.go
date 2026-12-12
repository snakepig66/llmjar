// Package guardbad is an analyzers test fixture for layerGuard.
package guardbad

import (
	_ "github.com/QuantumNous/new-api/common" // want `layer violation: packages under types must not import github.com/QuantumNous/new-api/common`
)
