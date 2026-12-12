// Package guardbad is an analyzers test fixture for layerGuard.
package guardbad

import (
	_ "github.com/QuantumNous/new-api/pkg/foo" // want `layer violation: packages under constant must not import github.com/QuantumNous/new-api/pkg/foo`
)
