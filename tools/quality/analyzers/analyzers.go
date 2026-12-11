// Package analyzers contains the custom Go analyzers used by llmjar-lint.
//
// Every analyzer is a standard golang.org/x/tools/go/analysis analyzer: it has
// a stable name and Doc, reports diagnostics through analysis.Pass.Reportf, and
// requires no facts, so it works both with the multichecker driver and with
// go vet -vettool.
//
// Package layout:
//
//   - ModernGo reports empty interface types and reflect.Ptr.
//   - LayerGuard reports forbidden host-module dependency directions.
//   - ModuleBoundary keeps relaykit and tokenkit independently buildable.
//   - JSONGuard reports direct encoding/json calls in host application packages.
//
// The host-module analyzers (LayerGuard and JSONGuard) detect at run time
// whether the package under analysis belongs to the root new-api module or to
// one of the nested kit modules, so CI can run the same vettool in all three
// modules without extra flags.
package analyzers

import (
	"strings"

	"golang.org/x/tools/go/analysis"
)

const (
	// rootModulePath is the import path of the repository's root Go module.
	rootModulePath = "github.com/QuantumNous/new-api"
	// relaykitModulePath and tokenkitModulePath are nested Go modules that
	// must stay independently buildable (root go.mod replaces both).
	relaykitModulePath = rootModulePath + "/relaykit"
	tokenkitModulePath = rootModulePath + "/tokenkit"
)

// packagePath returns the analyzed package's normalized import path. go vet
// analyzes test variants whose package path carries a " [pkg.test]" suffix; the
// suffix is stripped so layer and module detection sees the real package.
func packagePath(pass *analysis.Pass) string {
	path := pass.Pkg.Path()
	if i := strings.IndexAny(path, " ["); i >= 0 {
		path = path[:i]
	}
	return path
}

// isUnder reports whether path is prefix itself or a subpackage of prefix.
func isUnder(path, prefix string) bool {
	return path == prefix || strings.HasPrefix(path, prefix+"/")
}

// isKitModule reports whether path belongs to relaykit or tokenkit.
func isKitModule(path string) bool {
	return isUnder(path, relaykitModulePath) || isUnder(path, tokenkitModulePath)
}

// isHostPackage reports whether path belongs to the root new-api module and is
// not part of a nested kit module. Host-only analyzers use it to stay inert
// when the vettool runs inside relaykit or tokenkit.
func isHostPackage(path string) bool {
	return isUnder(path, rootModulePath) && !isKitModule(path)
}
