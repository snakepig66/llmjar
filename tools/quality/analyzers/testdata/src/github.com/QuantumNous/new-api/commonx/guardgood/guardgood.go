// Package guardgood is an analyzers test fixture for layerGuard: "commonx" is
// not the common layer, so its imports must not be reported.
package guardgood

import (
	_ "github.com/QuantumNous/new-api/model"
)
