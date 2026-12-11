package analyzers

import (
	"strconv"

	"golang.org/x/tools/go/analysis"
)

// ModuleBoundary keeps the nested relaykit and tokenkit Go modules
// independently buildable:
//
//   - a package of the relaykit module must not import the host module
//     (github.com/QuantumNous/new-api/...) outside the relaykit module itself,
//     and must not import tokenkit;
//   - a package of the tokenkit module must not import the host module at all,
//     including relaykit (and therefore also not root);
//   - both kit modules may import their own packages and third-party modules.
//
// Because the modules are built independently (GOWORK=off), a host-module
// import would be a compile error outside a replace-aware root build. The
// analyzer catches the dependency at review time, before a build failure.
// Diagnostics point at the offending import.
var ModuleBoundary = &analysis.Analyzer{
	Name: "moduleBoundary",
	Doc: `report imports that break independent buildability of relaykit and tokenkit

moduleBoundary checks the nested Go modules:
  - relaykit packages must not import host-module (github.com/QuantumNous/new-api/...)
    packages outside relaykit, and must not import tokenkit packages;
  - tokenkit packages must not import the host module at all (root or relaykit).

Both modules may import their own packages and third-party modules. The analyzer
reports nothing outside those two modules.`,
	Run: runModuleBoundary,
}

func runModuleBoundary(pass *analysis.Pass) (any, error) {
	pkg := packagePath(pass)
	var allowedPrefixes []string
	switch {
	case isUnder(pkg, relaykitModulePath):
		allowedPrefixes = []string{relaykitModulePath}
	case isUnder(pkg, tokenkitModulePath):
		allowedPrefixes = []string{tokenkitModulePath}
	default:
		return nil, nil
	}
	for _, file := range pass.Files {
		for _, imp := range file.Imports {
			path, err := strconv.Unquote(imp.Path.Value)
			if err != nil {
				continue
			}
			if !isUnder(path, rootModulePath) {
				continue
			}
			if isUnderAny(path, allowedPrefixes) {
				continue
			}
			pass.Reportf(imp.Pos(), "module boundary violation: packages under %s must not import %s", moduleName(pkg), path)
		}
	}
	return nil, nil
}

// moduleName returns the kit module name for diagnostics.
func moduleName(pkg string) string {
	if isUnder(pkg, tokenkitModulePath) {
		return "tokenkit"
	}
	return "relaykit"
}

// isUnderAny reports whether path is prefix or a subpackage of any prefix.
func isUnderAny(path string, prefixes []string) bool {
	for _, prefix := range prefixes {
		if isUnder(path, prefix) {
			return true
		}
	}
	return false
}
