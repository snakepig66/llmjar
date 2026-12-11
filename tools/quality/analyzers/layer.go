package analyzers

import (
	"strconv"
	"strings"

	"golang.org/x/tools/go/analysis"
)

// layerRule describes one architectural layer of the host module: every
// package under a layer directory may not import packages under the listed
// top-level directories.
type layerRule struct {
	// dir is the layer directory relative to the host module root, for
	// example "common" or "relay/helper".
	dir string
	// forbid lists top-level host-module directories this layer may not
	// import. Both an exact import and any subpackage import are violations.
	forbid []string
}

// layerRules is the enforced host-module layering. The order is irrelevant:
// exactly one rule matches a given package (the longest matching layer dir).
var layerRules = []layerRule{
	{dir: "common", forbid: []string{"controller", "middleware", "relay", "router", "service", "model", "setting"}},
	{dir: "model", forbid: []string{"controller", "middleware", "relay", "router", "service"}},
	{dir: "service", forbid: []string{"controller", "middleware", "router"}},
	{dir: "pkg", forbid: []string{"controller", "middleware", "relay", "router", "service", "model"}},
	{dir: "types", forbid: []string{"controller", "middleware", "relay", "router", "service", "model", "common", "setting", "pkg"}},
	{dir: "constant", forbid: []string{"controller", "middleware", "relay", "router", "service", "model", "common", "setting", "pkg"}},
	{dir: "logger", forbid: []string{"controller", "middleware", "relay", "router", "service", "model", "common", "setting", "pkg"}},
	{dir: "relay/common", forbid: []string{"controller", "middleware", "router", "service", "model"}},
	{dir: "relay/helper", forbid: []string{"controller", "middleware", "router", "service", "model"}},
	{dir: "dto", forbid: []string{"controller", "middleware", "relay", "router", "service", "model", "setting"}},
}

// legacyLayerEdge identifies one pre-existing dependency inversion that the
// layering rules above would report.
type legacyLayerEdge struct {
	// pkg is the host-module-relative package path that imports (for example
	// "model" or "relay/helper").
	pkg string
	// imported is the host-module-relative imported package path (for
	// example "relay/common").
	imported string
}

// legacyLayerEdges records dependency inversions that predate layerGuard and
// exist in the committed tree. The guard does not report them so CI can gate
// new violations; every entry below is documented tracked debt that should be
// removed by untangling the dependency rather than by widening the rules. The
// exemption is exact: a new edge is still reported even for a package that
// appears here, and only the exact imported package path recorded below is
// exempt.
var legacyLayerEdges = map[legacyLayerEdge]bool{
	// Known violation: logger imports the common utility package.
	{pkg: "logger", imported: "common"}: true,
	// Known violation: logger imports setting/operation_setting.
	{pkg: "logger", imported: "setting/operation_setting"}: true,
	// Known violation: model imports the relay/common helper package.
	{pkg: "model", imported: "relay/common"}: true,
	// Known violation: pkg/jsplugin imports the relay/common helper package.
	{pkg: "pkg/jsplugin", imported: "relay/common"}: true,
	// Known violation: pkg/perf_metrics imports the model package.
	{pkg: "pkg/perf_metrics", imported: "model"}: true,
	// Known violation: pkg/perf_metrics imports the relay/common helper package.
	{pkg: "pkg/perf_metrics", imported: "relay/common"}: true,
	// Known violation: relay/helper imports the model package.
	{pkg: "relay/helper", imported: "model"}: true,
	// Known violation: relay/helper imports the service package.
	{pkg: "relay/helper", imported: "service"}: true,
	// Known violation: types imports the common utility package.
	{pkg: "types", imported: "common"}: true,
}

// LayerGuard reports forbidden import directions between the host module's
// architectural layers: lower layers must not depend on higher ones. The rules
// are:
//
//   - common/ must not import controller, middleware, relay, router, service,
//     model or setting;
//   - model/ must not import controller, middleware, relay, router or service;
//   - service/ must not import controller, middleware or router;
//   - pkg/ must not import controller, middleware, relay, router, service or
//     model;
//   - types/, constant/ and logger/ must not import controller, middleware,
//     relay, router, service, model, common, setting or pkg;
//   - relay/common/ and relay/helper/ must not import controller, middleware,
//     router, service or model;
//   - dto/ must not import controller, middleware, relay, router, service,
//     model or setting.
//
// Diagnostics point at the offending import. The analyzer only applies to the
// root new-api module; it reports nothing for relaykit and tokenkit packages,
// which are checked for their own boundaries by moduleBoundary.
var LayerGuard = &analysis.Analyzer{
	Name: "layerGuard",
	Doc: `report forbidden import directions between host-module architectural layers

layerGuard enforces that lower layers do not import higher ones:
  - common/ must not import controller, middleware, relay, router, service, model, setting;
  - model/ must not import controller, middleware, relay, router, service;
  - service/ must not import controller, middleware, router;
  - pkg/ must not import controller, middleware, relay, router, service, model;
  - types/, constant/ and logger/ must not import controller, middleware, relay, router, service, model, common, setting, pkg;
  - relay/common/ and relay/helper/ must not import controller, middleware, router, service, model;
  - dto/ must not import controller, middleware, relay, router, service, model, setting.

The analyzer is host-only: it reports nothing for relaykit or tokenkit packages,
so the same vettool invocation works in all three modules. A small number of
pre-existing dependency inversions are grandfathered in the analyzer source so
CI gates new regressions without failing on known debt.`,
	Run: runLayerGuard,
}

func runLayerGuard(pass *analysis.Pass) (any, error) {
	pkg := packagePath(pass)
	if !isHostPackage(pkg) {
		return nil, nil
	}
	rel := hostRelativePath(pkg)
	if rel == "" {
		// The module root package (main) is not part of a layer.
		return nil, nil
	}
	rule, ok := layerRuleFor(rel)
	if !ok {
		return nil, nil
	}
	for _, file := range pass.Files {
		for _, imp := range file.Imports {
			path, err := strconv.Unquote(imp.Path.Value)
			if err != nil {
				continue
			}
			imported, ok := forbiddenLayerImport(path, rule.forbid)
			if !ok {
				continue
			}
			if legacyLayerEdges[legacyLayerEdge{pkg: rel, imported: imported}] {
				continue
			}
			pass.Reportf(imp.Pos(), "layer violation: packages under %s must not import %s", rule.dir, path)
		}
	}
	return nil, nil
}

// layerRuleFor returns the rule whose layer directory contains rel.
func layerRuleFor(rel string) (layerRule, bool) {
	best := -1
	for i, rule := range layerRules {
		if pathHasPrefix(rel, rule.dir) {
			if best < 0 || len(rule.dir) > len(layerRules[best].dir) {
				best = i
			}
		}
	}
	if best < 0 {
		return layerRule{}, false
	}
	return layerRules[best], true
}

// forbiddenLayerImport reports the host-module-relative name of the first
// forbidden top-level directory that importPath falls under.
func forbiddenLayerImport(importPath string, forbid []string) (string, bool) {
	rel := hostRelativePath(importPath)
	if rel == "" {
		return "", false
	}
	for _, dir := range forbid {
		if pathHasPrefix(rel, dir) {
			return rel, true
		}
	}
	return "", false
}

// pathHasPrefix reports whether rel is dir itself or a path inside dir.
func pathHasPrefix(rel, dir string) bool {
	return rel == dir || strings.HasPrefix(rel, dir+"/")
}

// hostRelativePath returns path relative to the host module root, or "" when
// path is not part of the host module.
func hostRelativePath(path string) string {
	if path == rootModulePath {
		return ""
	}
	if !isUnder(path, rootModulePath) {
		return ""
	}
	return path[len(rootModulePath)+1:]
}
