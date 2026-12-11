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

	for _, rel := range []string{"relay/channel/x", "commonx", "", "main"} {
		if _, ok := layerRuleFor(rel); ok {
			t.Fatalf("layerRuleFor(%q) matched, want no rule", rel)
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
