package analyzers

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestIsUnder(t *testing.T) {
	require.True(t, isUnder(rootModulePath, rootModulePath))
	require.True(t, isUnder(rootModulePath+"/common", rootModulePath))
	require.True(t, isUnder(relaykitModulePath+"/dto", relaykitModulePath))
	assert.False(t, isUnder(rootModulePath+"/commonx", rootModulePath+"/common"))
	assert.False(t, isUnder(rootModulePath+"-extra/common", rootModulePath))
}

func TestIsHostPackage(t *testing.T) {
	require.True(t, isHostPackage(rootModulePath))
	require.True(t, isHostPackage(rootModulePath+"/relay/common"))
	assert.False(t, isHostPackage(relaykitModulePath))
	assert.False(t, isHostPackage(relaykitModulePath+"/relayconvert"))
	assert.False(t, isHostPackage(tokenkitModulePath+"/estimate"))
	assert.False(t, isHostPackage("fmt"))
}

func TestHostRelativePath(t *testing.T) {
	assert.Equal(t, "relay/common", hostRelativePath(rootModulePath+"/relay/common"))
	assert.Equal(t, relaykitModulePath[len(rootModulePath)+1:]+"/dto", hostRelativePath(relaykitModulePath+"/dto"))
	assert.Empty(t, hostRelativePath(rootModulePath))
	assert.Empty(t, hostRelativePath("fmt"))
}

func TestLayerRuleFor(t *testing.T) {
	rule, ok := layerRuleFor("relay/common/guardbad")
	require.True(t, ok)
	assert.Equal(t, "relay/common", rule.dir)

	rule, ok = layerRuleFor("service")
	require.True(t, ok)
	assert.Equal(t, "service", rule.dir)

	rule, ok = layerRuleFor("relay/channel/x")
	require.True(t, ok)
	assert.Equal(t, "relay/channel", rule.dir)

	rule, ok = layerRuleFor("setting/billing_setting")
	require.True(t, ok)
	assert.Equal(t, "setting", rule.dir)

	// The longest matching layer directory wins: relay/channel is a more
	// specific rule than relay.
	rule, ok = layerRuleFor("relay/channel")
	require.True(t, ok)
	assert.Equal(t, "relay/channel", rule.dir)

	// The top of the layering (handlers, route table, e2e harness) has no
	// rule, and neither does a path that merely starts with a layer name.
	for _, rel := range []string{"controller", "router", "e2e", "commonx", "", "main"} {
		if _, ok := layerRuleFor(rel); ok {
			t.Fatalf("layerRuleFor(%q) matched, want no rule", rel)
		}
	}
}

// TestLayerRulesCoverEveryHostTree pins the rules that keep layerGuard from
// being inert on the trees it used to skip (relay, relay/channel,
// relay/common_handler, relay/constant, setting, middleware, marketplace, i18n,
// oauth, plugins). Only the setting rule has a fixture package; this table is
// the unit-level counterpart for the rest.
func TestLayerRulesCoverEveryHostTree(t *testing.T) {
	want := map[string][]string{
		"relay":                {"controller", "middleware", "router"},
		"relay/channel":        {"controller", "middleware", "router"},
		"relay/common_handler": {"controller", "middleware", "router"},
		"relay/constant":       {"controller", "middleware", "router", "service", "model", "common", "setting", "pkg"},
		"setting":              {"controller", "middleware", "relay", "router", "service", "model"},
		"middleware":           {"controller", "router"},
		"marketplace":          {"controller", "middleware", "router"},
		"i18n":                 {"controller", "middleware", "relay", "router", "service", "model", "common", "setting", "pkg"},
		"oauth":                {"controller", "middleware", "relay", "router", "service", "model"},
		"plugins":              {"controller", "middleware", "relay", "router", "service", "model"},
	}
	for dir, forbid := range want {
		rule, ok := layerRuleFor(dir)
		require.True(t, ok, "no layer rule for %q", dir)
		assert.Equal(t, dir, rule.dir)
		assert.ElementsMatch(t, forbid, rule.forbid, "forbidden imports of %q", dir)
		for _, imported := range forbid {
			rel, forbidden := forbiddenLayerImport(rootModulePath+"/"+imported, rule.forbid)
			require.True(t, forbidden, "%q must forbid %q", dir, imported)
			assert.Equal(t, imported, rel)
		}
	}
}

// TestLegacyLayerEdgesAreTrackedDebt guards the exemption list from going stale:
// every grandfathered edge must still name a real layer rule and a package that
// rule really forbids.
func TestLegacyLayerEdgesAreTrackedDebt(t *testing.T) {
	require.NotEmpty(t, legacyLayerEdges)
	for edge := range legacyLayerEdges {
		rule, ok := layerRuleFor(edge.pkg)
		require.True(t, ok, "legacy edge importer %q has no layer rule; remove the stale exemption", edge.pkg)
		imported, forbidden := forbiddenLayerImport(rootModulePath+"/"+edge.imported, rule.forbid)
		require.True(t, forbidden, "legacy edge %q -> %q is no longer forbidden; remove the stale exemption", edge.pkg, edge.imported)
		assert.Equal(t, edge.imported, imported)
	}
}
