// Package guardbad is an analyzers test fixture for layerGuard.
package guardbad

import (
	_ "github.com/QuantumNous/new-api/relay/channel/x" // want `layer violation: packages under model must not import github.com/QuantumNous/new-api/relay/channel/x`
	_ "github.com/QuantumNous/new-api/service"         // want `layer violation: packages under model must not import github.com/QuantumNous/new-api/service`
)
