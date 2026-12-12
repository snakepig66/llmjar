package analyzers

import (
	"go/ast"
	"go/types"
	"strings"

	"golang.org/x/tools/go/analysis"
)

// jsonAllowedPrefixes lists host-module packages that may call encoding/json
// directly. These are infrastructure and wire-codec packages where the wrapper
// would be circular or meaningless:
//
//   - common: implements the JSON wrappers themselves;
//   - relay/channel/...: provider wire codecs and DTO round-tripping;
//   - pkg/...: standalone infrastructure helpers;
//   - oauth/...: OAuth/OIDC protocol code;
//   - marketplace/...: marketplace API/client code;
//   - e2e/...: end-to-end test harness.
//
// Measured on 2026-12-11 by emptying this list and running the vettool over the
// root module: jsonGuard then reports 109 call sites in 42 production files, of
// which 61 are under relay/channel/... - and relay/ has no other direct
// encoding/json caller in production code, so relay/channel holds 61 of the 61
// relay call sites. The allowlist is therefore not a narrow infrastructure
// exception: it covers every direct call site in the committed tree, which
// makes the guard report nothing today. Its value is blocking new direct calls
// in the application layers (controller, service, model, middleware, router,
// setting, dto, types, constant, logger, i18n, plugins). Migrating the
// allowlisted relay/channel call sites is deliberately not done by the guard.
var jsonAllowedPrefixes = []string{
	rootModulePath + "/common",
	rootModulePath + "/relay/channel",
	rootModulePath + "/pkg",
	rootModulePath + "/oauth",
	rootModulePath + "/marketplace",
	rootModulePath + "/e2e",
}

// jsonReplacements maps the reported encoding/json entry points to the
// common wrapper that replaces them.
var jsonReplacements = map[string]string{
	"Marshal":    "common.Marshal",
	"Unmarshal":  "common.Unmarshal",
	"NewDecoder": "common.DecodeJson",
}

// jsonGuardedFunctions is the report surface: direct encoding/json calls that
// application code must replace with common/* wrappers.
var jsonGuardedFunctions = map[string]bool{
	"Marshal":    true,
	"Unmarshal":  true,
	"NewDecoder": true,
	"NewEncoder": true,
	"Indent":     true,
}

// JSONGuard reports direct encoding/json marshal/unmarshal/decode calls in the
// host module's application packages. Per the repository JSON rule, business
// code must use the common.Marshal, common.Unmarshal, common.UnmarshalJsonStr,
// common.DecodeJson and common.GetJsonType wrappers.
//
// The guard only reports calls to json.Marshal, json.Unmarshal,
// json.NewDecoder, json.NewEncoder and json.Indent. References to encoding/json
// *types* (json.RawMessage, json.Number) are allowed, and test files are not
// reported: tests may decode fixtures with the standard library to keep the
// wrapper under test independent. There is no generated-file exemption - the
// analyzer never looks at how a file was produced, so a generated file in an
// application package is reported like any other. Infrastructure packages in
// jsonAllowedPrefixes (common, relay/channel, pkg, oauth, marketplace, e2e)
// are allowlisted, and packages outside the host module (relaykit, tokenkit)
// are ignored.
var JSONGuard = &analysis.Analyzer{
	Name: "jsonGuard",
	Doc: `report direct encoding/json marshal/unmarshal/decode calls in host application packages

jsonGuard reports json.Marshal, json.Unmarshal, json.NewDecoder,
json.NewEncoder and json.Indent calls in the root new-api module, except in
allowlisted infrastructure packages (common, relay/channel/..., pkg/...,
oauth/..., marketplace/..., e2e/...) and except test files. Application code
must use the common/* JSON wrappers. References to encoding/json types such as
json.RawMessage are allowed; only actual calls are reported.

Generated files are NOT exempted: only files whose name ends in _test.go are
skipped.

The analyzer is host-only: relaykit and tokenkit packages are ignored, and
relaykit code uses relaykit's kitutil wrappers instead.`,
	Run: runJSONGuard,
}

func runJSONGuard(pass *analysis.Pass) (any, error) {
	pkg := packagePath(pass)
	if !isHostPackage(pkg) {
		return nil, nil
	}
	for _, prefix := range jsonAllowedPrefixes {
		if isUnder(pkg, prefix) {
			return nil, nil
		}
	}
	for _, file := range pass.Files {
		if isTestFile(pass, file) {
			continue
		}
		ast.Inspect(file, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok {
				return true
			}
			name, ok := encodingJSONCall(pass, call)
			if !ok {
				return true
			}
			if replacement, ok := jsonReplacements[name]; ok {
				pass.Reportf(call.Pos(), "direct encoding/json.%s call: use %s instead", name, replacement)
			} else {
				pass.Reportf(call.Pos(), "direct encoding/json.%s call: JSON operations must use the common wrappers", name)
			}
			return true
		})
	}
	return nil, nil
}

// encodingJSONCall reports the encoding/json function name called by call, if
// any. The selector is resolved through type information, so aliased imports
// are handled and same-named selectors from other packages are not reported.
func encodingJSONCall(pass *analysis.Pass, call *ast.CallExpr) (string, bool) {
	var obj types.Object
	switch fun := call.Fun.(type) {
	case *ast.SelectorExpr:
		obj = pass.TypesInfo.Uses[fun.Sel]
	case *ast.Ident:
		obj = pass.TypesInfo.Uses[fun]
	default:
		return "", false
	}
	fn, ok := obj.(*types.Func)
	if !ok || fn.Pkg() == nil || fn.Pkg().Path() != "encoding/json" {
		return "", false
	}
	if !jsonGuardedFunctions[fn.Name()] {
		return "", false
	}
	return fn.Name(), true
}

// isTestFile reports whether file is a Go test file.
func isTestFile(pass *analysis.Pass, file *ast.File) bool {
	filename := pass.Fset.Position(file.Pos()).Filename
	return strings.HasSuffix(filename, "_test.go")
}
