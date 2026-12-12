// Package guardbad is an analyzers test fixture for layerGuard.
package guardbad

import (
	_ "github.com/QuantumNous/new-api/setting" // want `layer violation: packages under logger must not import github.com/QuantumNous/new-api/setting`
)
