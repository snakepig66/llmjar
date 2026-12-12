package analyzers_test

import (
	"testing"

	"example.com/llmjar/tools/quality/analyzers"

	"golang.org/x/tools/go/analysis/analysistest"
)

const hostModule = "github.com/QuantumNous/new-api"

// TestModernGo exercises the empty-interface and reflect.Ptr rewrites. The
// fixture also pins that non-empty interface types are left alone.
func TestModernGo(t *testing.T) {
	analysistest.Run(t, analysistest.TestData(), analyzers.ModernGo,
		hostModule+"/internal/moderngo",
	)
}

// TestLayerGuard exercises the architectural layer rules, the allowed
// lower-layer import direction, and the boundary between the "common" layer and
// a package whose path merely starts with "common". The setting rule is covered
// by the setting fixture; the other rules added when the analyzer stopped being
// inert on the uncovered trees (relay, relay/channel, relay/common_handler,
// relay/constant, middleware, marketplace, i18n, oauth, plugins) have no
// fixture package, so they are covered by the rule-table unit test in
// helpers_test.go and by running the analyzer over the repository itself
// (`make lint-go`).
func TestLayerGuard(t *testing.T) {
	analysistest.Run(t, analysistest.TestData(), analyzers.LayerGuard,
		hostModule+"/common/guardbad",
		hostModule+"/model/guardbad",
		hostModule+"/service/guardbad",
		hostModule+"/service/guardgood",
		hostModule+"/pkg/guardbad",
		hostModule+"/types/guardbad",
		hostModule+"/constant/guardbad",
		hostModule+"/logger/guardbad",
		hostModule+"/relay/common/guardbad",
		hostModule+"/relay/helper/guardbad",
		hostModule+"/dto/guardbad",
		hostModule+"/commonx/guardgood",
		hostModule+"/setting",
	)
}

// TestModuleBoundary exercises relaykit/tokenkit independence: own-module
// imports are allowed, host-module and cross-kit imports are reported.
func TestModuleBoundary(t *testing.T) {
	analysistest.Run(t, analysistest.TestData(), analyzers.ModuleBoundary,
		hostModule+"/relaykit/convert/guardbad",
		hostModule+"/relaykit/convert/guardgood",
		hostModule+"/tokenkit/estimate/guardbad",
		hostModule+"/tokenkit/estimate/guardgood",
	)
}

// TestJSONGuard exercises the reported encoding/json entry points, the
// allowlisted infrastructure packages, the test-file exemption, and the fact
// that relaykit and tokenkit packages are outside the host-only guard.
func TestJSONGuard(t *testing.T) {
	analysistest.Run(t, analysistest.TestData(), analyzers.JSONGuard,
		hostModule+"/controller",
		hostModule+"/middleware",
		hostModule+"/common",
		hostModule+"/pkg/foo",
		hostModule+"/relay/channel/x",
		hostModule+"/oauth",
		hostModule+"/marketplace",
		hostModule+"/e2e",
		hostModule+"/relaykit/convert/ignored",
		hostModule+"/tokenkit/estimate/ignored",
	)
}
