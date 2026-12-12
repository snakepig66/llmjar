// Package guardbad is an analyzers test fixture for layerGuard.
package guardbad

import (
	_ "github.com/QuantumNous/new-api/service" // want `layer violation: packages under relay/helper must not import github.com/QuantumNous/new-api/service`
)
