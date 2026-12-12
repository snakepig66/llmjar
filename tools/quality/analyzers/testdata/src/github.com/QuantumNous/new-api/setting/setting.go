// Package setting is an analyzers test fixture for layerGuard: configuration
// may not depend on the request pipeline or the domain layers above it.
package setting

import (
	_ "github.com/QuantumNous/new-api/controller"   // want `layer violation: packages under setting must not import github.com/QuantumNous/new-api/controller`
	_ "github.com/QuantumNous/new-api/relay/common" // want `layer violation: packages under setting must not import github.com/QuantumNous/new-api/relay/common`
	_ "github.com/QuantumNous/new-api/service"      // want `layer violation: packages under setting must not import github.com/QuantumNous/new-api/service`
)
