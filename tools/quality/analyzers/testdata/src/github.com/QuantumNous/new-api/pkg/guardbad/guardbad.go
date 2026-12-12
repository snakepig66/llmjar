// Package guardbad is an analyzers test fixture for layerGuard.
package guardbad

import (
	_ "github.com/QuantumNous/new-api/model" // want `layer violation: packages under pkg must not import github.com/QuantumNous/new-api/model`
)
