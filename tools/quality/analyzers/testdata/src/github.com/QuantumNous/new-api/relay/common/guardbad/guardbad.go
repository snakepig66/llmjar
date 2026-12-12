// Package guardbad is an analyzers test fixture for layerGuard.
package guardbad

import (
	_ "github.com/QuantumNous/new-api/model" // want `layer violation: packages under relay/common must not import github.com/QuantumNous/new-api/model`
)
