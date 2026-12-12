// Package guardbad is an analyzers test fixture for layerGuard.
package guardbad

import (
	_ "github.com/QuantumNous/new-api/controller" // want `layer violation: packages under service must not import github.com/QuantumNous/new-api/controller`
	_ "github.com/QuantumNous/new-api/router"     // want `layer violation: packages under service must not import github.com/QuantumNous/new-api/router`
)
