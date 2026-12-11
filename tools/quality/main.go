// Command llmjar-lint is the repository's Go static-analysis vet tool. It hosts
// the custom analyzers in the analyzers subpackage and can be used either as a
// standalone whole-program driver or as a go vet tool.
//
// Build it once from this directory:
//
//	cd tools/quality && go build -trimpath -o ../../bin/llmjar-lint .
//
// Run it as a go vet replacement (package-at-a-time mode):
//
//	go vet -vettool=/path/to/llmjar-lint ./...            # host module (repo root)
//	cd relaykit && GOWORK=off go vet -vettool=/path/to/llmjar-lint ./...
//	cd tokenkit && GOWORK=off go vet -vettool=/path/to/llmjar-lint ./...
//
// Or run it standalone against package patterns:
//
//	llmjar-lint ./...
//	llmjar-lint -layerGuard=false ./...   # disable one analyzer by name
//
// Analyzers:
//
//   - modernGo: reports empty interface type expressions (use any) and
//     reflect.Ptr (use reflect.Pointer).
//   - layerGuard: reports forbidden import directions between the host module's
//     architectural layers. It only applies to packages of the host module; the
//     analyzer is inert for the relaykit and tokenkit modules.
//   - moduleBoundary: keeps relaykit and tokenkit independently buildable by
//     reporting imports of the host module from either kit module (and of
//     relaykit from tokenkit).
//   - jsonGuard: reports direct encoding/json marshal/unmarshal/decode calls in
//     host-module application packages; common/* wrappers are allowlisted.
//
// layerGuard and jsonGuard are host-only: when the parent module is relaykit or
// tokenkit these analyzers detect the submodule package path and report
// nothing, so the same vet invocation works in all three modules without extra
// flags.
package main

import (
	"example.com/llmjar/tools/quality/analyzers"

	"golang.org/x/tools/go/analysis/multichecker"
)

func main() {
	multichecker.Main(
		analyzers.ModernGo,
		analyzers.LayerGuard,
		analyzers.ModuleBoundary,
		analyzers.JSONGuard,
	)
}
