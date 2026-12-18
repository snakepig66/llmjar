package marketplace

// modelpool_test.go — 模型池 / 渠道池 P1: migrations, seeds, legacy migration,
// alias resolution and the bare accessors (the admin HTTP surface is covered in
// api_admin_test.go).

import (
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/QuantumNous/new-api/common"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
)

// seedPool migrates and seeds the three pool tables on an already migrated
// database.
func seedPool(t *testing.T, db *gorm.DB) {
	t.Helper()
	require.NoError(t, MigrateModelChannelPool(db))
	require.NoError(t, SeedModelChannelPool(db))
}

func countRows(t *testing.T, db *gorm.DB, model any) int64 {
	t.Helper()
	var n int64
	require.NoError(t, db.Model(model).Count(&n).Error)
	return n
}

// TestModelPoolMigrateAndSeedIdempotent checks the three seed sets and that a
// second startup changes nothing.
func TestModelPoolMigrateAndSeedIdempotent(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)
	seedPool(t, db)

	assert.EqualValues(t, len(modelPoolSeeds), countRows(t, db, &ModelPool{}))
	assert.EqualValues(t, len(channelPoolSeeds), countRows(t, db, &ChannelPool{}))
	assert.EqualValues(t, len(poolChannelModelSeeds), countRows(t, db, &ChannelModel{}))

	// Seeded model content.

	// Seeded model content.
	glm, ok := ModelPoolByName(db, "glm-5.3")
	require.True(t, ok)
	assert.Equal(t, "zhipu", glm.OriginVendor)
	assert.EqualValues(t, 200000, glm.ContextLength)
	assert.ElementsMatch(t, []string{"text", "reasoning", "tools", "search", "cache"}, parseModelCapabilities(glm.Capabilities))
	assert.ElementsMatch(t, []string{"glm5.3", "GLM-5.3", "zhipu/glm-5.3"}, parseStringList(glm.Aliases))
	assert.Equal(t, PoolStatusActive, glm.Status)
	assert.NotEmpty(t, glm.VerifyPrompt)

	// Seeded channel content.
	ark, ok := ChannelPoolBySlug(db, "volcengine-ark")
	require.True(t, ok)
	assert.Equal(t, ChannelKindOfficial, ark.Kind)
	assert.True(t, ark.StripV1Prefix)
	assert.Contains(t, parseStringList(ark.DenyPaths), "/api/coding")
	assert.Equal(t, "openai", ark.Adaptor)

	plan, ok := ChannelPoolBySlug(db, "aliyun-bailian-coding-plan")
	require.True(t, ok)
	assert.Equal(t, ChannelKindPlan, plan.Kind)
	assert.Equal(t, `^sk-(sp|ws)-`, plan.KeyPattern)
	assert.NotEmpty(t, plan.QuotaWindow)
	assert.Nil(t, plan.TermsCheckedAt)

	// A second seed is a no-op.
	require.NoError(t, SeedModelChannelPool(db))
	assert.EqualValues(t, len(modelPoolSeeds), countRows(t, db, &ModelPool{}))
	assert.EqualValues(t, len(channelPoolSeeds), countRows(t, db, &ChannelPool{}))
	assert.EqualValues(t, len(poolChannelModelSeeds), countRows(t, db, &ChannelModel{}))
}

// TestModelPoolCapabilitiesSeedAndLegacyUpgrade pins the capability tags of
// the seeded standard models and the compatibility rules for rows written by
// earlier releases: a legacy set is upgraded on startup, an operator-edited
// set is preserved, and legacy aliases/duplicates normalize on read.
func TestModelPoolCapabilitiesSeedAndLegacyUpgrade(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)

	want := map[string][]string{
		"deepseek-flash":       {CapabilityText, CapabilityReasoning, CapabilityVision, CapabilityTools, CapabilitySearch, CapabilityCache},
		"deepseek-v4-pro":      {CapabilityText, CapabilityReasoning, CapabilityTools, CapabilitySearch, CapabilityCache},
		"kimi-k3.1-pro":        {CapabilityText, CapabilityReasoning, CapabilityVision, CapabilityVideo, CapabilityTools, CapabilitySearch, CapabilityCache},
		"kimi-k3":              {CapabilityText, CapabilityReasoning, CapabilityVision, CapabilityVideo, CapabilityTools, CapabilitySearch, CapabilityCache},
		"kimi-k2.7-code":       {CapabilityText, CapabilityReasoning, CapabilityTools, CapabilityCache},
		"kimi-k2.6":            {CapabilityText, CapabilityReasoning, CapabilityTools, CapabilityCache},
		"kimi-k2":              {CapabilityText, CapabilityTools},
		"glm-5.3":              {CapabilityText, CapabilityReasoning, CapabilityTools, CapabilitySearch, CapabilityCache},
		"glm-5.3-flash":        {CapabilityText, CapabilityReasoning, CapabilityVision, CapabilityVideo, CapabilityTools, CapabilitySearch, CapabilityCache},
		"glm-5.3-flashx":       {CapabilityText, CapabilityReasoning, CapabilityVision, CapabilityVideo, CapabilityTools, CapabilitySearch, CapabilityCache},
		"glm-5.2":              {CapabilityText, CapabilityReasoning, CapabilityTools, CapabilitySearch, CapabilityCache},
		"glm-4.7-flash":        {CapabilityText, CapabilityReasoning, CapabilityTools, CapabilitySearch, CapabilityCache},
		"glm-4.6":              {CapabilityText, CapabilityReasoning, CapabilityTools, CapabilitySearch, CapabilityCache},
		"minimax-m3":           {CapabilityText, CapabilityReasoning, CapabilityVision, CapabilityVideo, CapabilityTools, CapabilitySearch, CapabilityCache},
		"minimax-m3.1-flash":   {CapabilityText, CapabilityReasoning, CapabilityVision, CapabilityVideo, CapabilityTools, CapabilitySearch, CapabilityCache},
		"minimax-m2":           {CapabilityText, CapabilityReasoning, CapabilityTools},
		"qwen3.8-max":          {CapabilityText, CapabilityReasoning, CapabilityVision, CapabilityVideo, CapabilityTools, CapabilitySearch, CapabilityCache},
		"qwen3.7-plus":         {CapabilityText, CapabilityReasoning, CapabilityVision, CapabilityVideo, CapabilityTools, CapabilitySearch, CapabilityCache},
		"qwen3.8-flash":        {CapabilityText, CapabilityReasoning, CapabilityVision, CapabilityVideo, CapabilityTools, CapabilitySearch, CapabilityCache},
		"text-embedding-v4":    {CapabilityEmbedding},
		"text-embedding-v3":    {CapabilityEmbedding},
		"doubao-seed-evolving": {CapabilityText, CapabilityReasoning, CapabilityVision, CapabilityVideo, CapabilityAudio, CapabilityTools, CapabilitySearch, CapabilityCache},
	}
	require.Len(t, want, len(modelPoolSeeds), "every seeded model has an expected capability set")
	for i := range modelPoolSeeds {
		name := modelPoolSeeds[i].Name
		row, ok := ModelPoolByName(db, name)
		require.True(t, ok, name)
		wantCaps := want[name]
		assert.ElementsMatch(t, wantCaps, parseModelCapabilities(row.Capabilities), name)
		var stored []string
		require.NoError(t, common.UnmarshalJsonStr(row.Capabilities, &stored), name)
		assert.Len(t, stored, len(wantCaps), "%s seed stores each tag once", name)
	}

	// Simulate an existing deployment: deepseek-flash/glm-4.7-flash/qwen3.8-max
	// still carry the legacy seed set (qwen with an alias and duplicate), while
	// glm-5.3 was edited by an operator and deepseek-v4-pro was cleared.
	legacyOps := []struct {
		name string
		raw  string
	}{
		{"deepseek-flash", `["text","tools","cache"]`},
		{"glm-4.7-flash", `["text","tools"]`},
		{"qwen3.8-max", `["chat","tools","tools","cache","unknown-tag"]`},
		{"glm-5.3", `["text","tools"]`},
		{"deepseek-v4-pro", ``},
	}
	for _, op := range legacyOps {
		require.NoError(t, db.Model(&ModelPool{}).Where("name = ?", op.name).
			Update("capabilities", op.raw).Error)
	}

	require.NoError(t, SeedModelChannelPool(db))
	require.NoError(t, SeedModelChannelPool(db), "the upgrade is idempotent")

	capsOf := func(name string) []string {
		row, ok := ModelPoolByName(db, name)
		require.True(t, ok, name)
		return parseModelCapabilities(row.Capabilities)
	}
	assert.ElementsMatch(t, want["deepseek-flash"], capsOf("deepseek-flash"), "legacy cache-only seed is upgraded")
	assert.ElementsMatch(t, want["glm-4.7-flash"], capsOf("glm-4.7-flash"), "legacy text/tools seed is upgraded")
	assert.ElementsMatch(t, want["qwen3.8-max"], capsOf("qwen3.8-max"), "legacy aliases and duplicates still count as the legacy set")
	assert.Equal(t, []string{CapabilityText, CapabilityTools}, capsOf("glm-5.3"), "operator-edited capabilities are preserved")
	assert.Empty(t, capsOf("deepseek-v4-pro"), "an operator-cleared capability set is preserved")
	assert.Equal(t, []string{CapabilityText, CapabilityTools}, capsOf("kimi-k2"), "a model whose seed set did not change stays as is")
}

// TestModelPoolResolveAlias covers case-insensitive Name and Aliases matching.
func TestModelPoolResolveAlias(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)
	seedPool(t, db)

	for _, input := range []string{"glm5.3", "GLM-5.3", "zhipu/glm-5.3", "glm-5.3", "  GLM5.3  "} {
		got, ok := ModelPoolResolveAlias(db, input)
		assert.True(t, ok, input)
		assert.Equal(t, "glm-5.3", got, input)
	}
	got, ok := ModelPoolResolveAlias(db, "DeepSeek-Flash")
	assert.True(t, ok)
	assert.Equal(t, "deepseek-flash", got)

	_, ok = ModelPoolResolveAlias(db, "unknown-model")
	assert.False(t, ok)
	_, ok = ModelPoolResolveAlias(db, "")
	assert.False(t, ok)
	_, ok = ModelPoolResolveAlias(nil, "glm-5.3")
	assert.False(t, ok)
}

// TestChannelPoolAsVendor checks the Vendor field mapping used by probe/relay
// call sites.
func TestChannelPoolAsVendor(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)
	seedPool(t, db)

	v, ok := ChannelPoolAsVendor(db, "zhipu")
	require.True(t, ok)
	assert.Equal(t, "zhipu", v.ID)
	assert.Equal(t, "智谱 BigModel", v.DisplayName)
	assert.Equal(t, VendorTierOfficial, v.Tier)
	assert.Equal(t, "https://open.bigmodel.cn/api/paas/v4", v.Protocols.OpenAI)
	assert.Equal(t, "https://open.bigmodel.cn/api/anthropic", v.Protocols.Anthropic)
	assert.Equal(t, "openai", v.Adaptor)
	assert.True(t, v.StripV1Prefix)
	assert.False(t, v.PassthroughBody)
	assert.Equal(t, []string{"/api/coding/paas/v4"}, v.DenyPaths)
	assert.Contains(t, v.Models, "glm-5.3")
	assert.Contains(t, v.Models, "glm-4.6")

	plan, ok := ChannelPoolAsVendor(db, "volcengine-ark-coding-plan")
	require.True(t, ok)
	assert.Equal(t, ChannelKindPlan, plan.Tier)
	assert.Equal(t, "https://ark.cn-beijing.volces.com/api/coding/v3", plan.BaseURL)
	assert.Empty(t, plan.DenyPaths)

	bailian, ok := ChannelPoolAsVendor(db, "aliyun-bailian")
	require.True(t, ok)
	assert.Equal(t, `^[a-z0-9-]+\.cn-beijing\.maas\.aliyuncs\.com$`, bailian.AllowHostPattern)
	assert.Equal(t, []string{"sk-sp-", "sk-ws-"}, bailian.DenyKeyPrefixes)

	_, ok = ChannelPoolAsVendor(db, "no-such-channel")
	assert.False(t, ok)
}

// TestUpsertChannelModelPoolConflictsAndValidation covers both unique-key
// conflicts and input validation.
func TestUpsertChannelModelPoolConflictsAndValidation(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)
	seedPool(t, db)

	// Same channel + upstream, different model → conflict.
	_, err := UpsertChannelModelPool(db, ChannelModel{
		ChannelSlug: "deepseek", UpstreamModel: "deepseek-flash", Model: "glm-5.3",
		CoefficientMilli: 1000, Status: PoolStatusActive,
	})
	assert.ErrorIs(t, err, ErrChannelModelConflict)

	// Same channel + model, different upstream → conflict.
	_, err = UpsertChannelModelPool(db, ChannelModel{
		ChannelSlug: "volcengine-ark", UpstreamModel: "deepseek-v3-2-flash-v2", Model: "deepseek-flash",
		CoefficientMilli: 1000, Status: PoolStatusActive,
	})
	assert.ErrorIs(t, err, ErrChannelModelConflict)

	// Coefficient range.
	_, err = UpsertChannelModelPool(db, ChannelModel{
		ChannelSlug: "moonshot", UpstreamModel: "glm-5.3-ms", Model: "glm-5.3",
		CoefficientMilli: 0, Status: PoolStatusActive,
	})
	assert.ErrorIs(t, err, ErrChannelModelCoefficient)
	_, err = UpsertChannelModelPool(db, ChannelModel{
		ChannelSlug: "moonshot", UpstreamModel: "glm-5.3-ms", Model: "glm-5.3",
		CoefficientMilli: 10001, Status: PoolStatusActive,
	})
	assert.ErrorIs(t, err, ErrChannelModelCoefficient)

	// Unknown channel/model and bad JSON/status.
	_, err = UpsertChannelModelPool(db, ChannelModel{
		ChannelSlug: "no-such", UpstreamModel: "x", Model: "glm-5.3",
		CoefficientMilli: 1000, Status: PoolStatusActive,
	})
	assert.ErrorIs(t, err, ErrChannelPoolNotFound)
	_, err = UpsertChannelModelPool(db, ChannelModel{
		ChannelSlug: "moonshot", UpstreamModel: "x", Model: "no-such-model",
		CoefficientMilli: 1000, Status: PoolStatusActive,
	})
	assert.ErrorIs(t, err, ErrModelPoolNotFound)
	_, err = UpsertChannelModelPool(db, ChannelModel{
		ChannelSlug: "moonshot", UpstreamModel: "glm-5.3-ms", Model: "glm-5.3",
		CoefficientMilli: 1000, Differences: "not-json", Status: PoolStatusActive,
	})
	assert.ErrorIs(t, err, ErrChannelModelDifferences)
	_, err = UpsertChannelModelPool(db, ChannelModel{
		ChannelSlug: "moonshot", UpstreamModel: "glm-5.3-ms", Model: "glm-5.3",
		CoefficientMilli: 1000, Status: "bogus",
	})
	assert.ErrorIs(t, err, ErrChannelModelStatusInvalid)

	// A valid new qualification.
	row, err := UpsertChannelModelPool(db, ChannelModel{
		ChannelSlug: "moonshot", UpstreamModel: "glm-5.3-ms", Model: "glm-5.3",
		CoefficientMilli: 1000, Differences: `{"no_tools":true}`, Status: PoolStatusActive,
	})
	require.NoError(t, err)
	assert.NotZero(t, row.ID)
	assert.EqualValues(t, 1000, row.CoefficientMilli)

	// Updating the same (channel, upstream) row updates in place.
	row, err = UpsertChannelModelPool(db, ChannelModel{
		ChannelSlug: "moonshot", UpstreamModel: "glm-5.3-ms", Model: "glm-5.3",
		CoefficientMilli: 800, Status: PoolStatusActive,
	})
	require.NoError(t, err)
	assert.EqualValues(t, 800, row.CoefficientMilli)
	var n int64
	require.NoError(t, db.Model(&ChannelModel{}).
		Where("channel_slug = ? AND upstream_model = ?", "moonshot", "glm-5.3-ms").Count(&n).Error)
	assert.EqualValues(t, 1, n)
}

// TestSetChannelModelVerification checks verified/ratio/verified_at updates.
func TestSetChannelModelVerification(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)
	seedPool(t, db)

	require.NoError(t, SetChannelModelVerification(db, "deepseek", "deepseek-flash", false, 0.5))
	row, ok := ChannelModelFor(db, "deepseek", "deepseek-flash")
	require.True(t, ok)
	assert.False(t, row.Verified)
	assert.InDelta(t, 0.5, row.FingerprintRatio, 1e-9)
	assert.Nil(t, row.VerifiedAt)
	_, ok = VerifiedChannelModelFor(db, "deepseek", "deepseek-flash")
	assert.False(t, ok)

	require.NoError(t, SetChannelModelVerification(db, "deepseek", "deepseek-flash", true, 0.99))
	row, ok = ChannelModelFor(db, "deepseek", "deepseek-flash")
	require.True(t, ok)
	assert.True(t, row.Verified)
	assert.InDelta(t, 0.99, row.FingerprintRatio, 1e-9)
	require.NotNil(t, row.VerifiedAt)
	_, ok = VerifiedChannelModelFor(db, "deepseek", "deepseek-flash")
	assert.True(t, ok)

	err := SetChannelModelVerification(db, "deepseek", "no-such-upstream", true, 1)
	assert.ErrorIs(t, err, ErrChannelModelNotFound)
}

// TestLegacyChannelMapMigrationIdempotent pre-seeds the legacy
// mp_channel_model_map with an operator row and checks it lands exactly once in
// mp_channel_models.
func TestLegacyChannelMapMigrationIdempotent(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db) // creates and seeds mp_channel_model_map

	legacy := ChannelModelMap{Vendor: "legacy-vendor", Model: "legacy-model", UpstreamModel: "legacy-upstream"}
	require.NoError(t, db.Create(&legacy).Error)

	seedPool(t, db)
	require.NoError(t, SeedModelChannelPool(db))

	var rows []ChannelModel
	require.NoError(t, db.Where("channel_slug = ?", "legacy-vendor").Find(&rows).Error)
	require.Len(t, rows, 1)
	assert.Equal(t, "legacy-model", rows[0].Model)
	assert.Equal(t, "legacy-upstream", rows[0].UpstreamModel)
	assert.EqualValues(t, 1000, rows[0].CoefficientMilli)
	assert.False(t, rows[0].Verified, "legacy map rows are not verified until a probe proves them")
	assert.Equal(t, PoolStatusActive, rows[0].Status)

	// The legacy table is retained.
	assert.EqualValues(t, len(channelModelSeeds)+1, countRows(t, db, &ChannelModelMap{}))
}

// TestSeedModelChannelPoolPriceDedupe removes identical non-origin price rows
// and keeps genuinely different ones.
func TestSeedModelChannelPoolPriceDedupe(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db) // SeedPrices writes identical ark/bailian copies
	seedPool(t, db)

	var copies int64
	require.NoError(t, db.Model(&PriceBook{}).
		Where("model = ? AND vendor IN ?", "deepseek-flash", []string{"volcengine-ark", "aliyun-bailian"}).
		Count(&copies).Error)
	assert.Zero(t, copies, "identical copies of the origin price are removed")

	var origin int64
	require.NoError(t, db.Model(&PriceBook{}).
		Where("model = ? AND vendor = ?", "deepseek-flash", "deepseek").Count(&origin).Error)
	assert.EqualValues(t, 1, origin, "origin vendor flat price row is kept")

	// A deliberately different price is kept and only logged.
	custom := PriceBook{
		Model: "deepseek-flash", Vendor: "custom-cloud", Tier: TierFlat, Version: 1,
		InputMicroPerMTok: 7, OutputMicroPerMTok: 8,
		CacheReadMicroPerMTok: 1, CacheWriteMicroPerMTok: 2,
		EffectiveAt: time.Now(),
	}
	require.NoError(t, db.Create(&custom).Error)
	require.NoError(t, SeedModelChannelPool(db))
	var kept int64
	require.NoError(t, db.Model(&PriceBook{}).Where("id = ?", custom.ID).Count(&kept).Error)
	assert.EqualValues(t, 1, kept)
}

// TestSeedModelChannelPoolPausesUnmappedListings checks the legacy-listing
// migration: unmapped listings are paused with exactly one migration probe,
// mapped listings are untouched and banned stays terminal.
func TestSeedModelChannelPoolPausesUnmappedListings(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)
	seedPool(t, db)

	live := Listing{
		SellerID: 1, ChannelID: 1, Vendor: "deepseek", Models: []string{"deepseek-flash"},
		MultiplierMilli: 500, Status: ListingLive, KeyFingerprint: "fp-live", Version: 1,
	}
	ghost := Listing{
		SellerID: 1, ChannelID: 2, Vendor: "ghost-vendor", Models: []string{"deepseek-flash"},
		MultiplierMilli: 500, Status: ListingLive, KeyFingerprint: "fp-ghost", Version: 1,
	}
	unmapped := Listing{
		SellerID: 1, ChannelID: 3, Vendor: "deepseek", Models: []string{"deepseek-flash", "bogus-model"},
		MultiplierMilli: 500, Status: ListingVerifying, KeyFingerprint: "fp-unmapped", Version: 1,
	}
	banned := Listing{
		SellerID: 1, ChannelID: 4, Vendor: "ghost-vendor", Models: []string{"deepseek-flash"},
		MultiplierMilli: 500, Status: ListingBanned, KeyFingerprint: "fp-banned", Version: 1,
	}
	for _, row := range []*Listing{&live, &ghost, &unmapped, &banned} {
		require.NoError(t, db.Create(row).Error)
	}

	require.NoError(t, SeedModelChannelPool(db))
	require.NoError(t, SeedModelChannelPool(db))

	reload := func(id int64) Listing {
		var row Listing
		require.NoError(t, db.Where("id = ?", id).Take(&row).Error)
		return row
	}
	assert.Equal(t, ListingLive, reload(live.ID).Status, "fully mapped listing is untouched")
	assert.Equal(t, ListingPaused, reload(ghost.ID).Status, "listing with an unknown channel is paused")
	assert.Equal(t, ListingDraft, reload(unmapped.ID).Status, "an unmapped verifying listing returns to draft, not a resumable pause")
	assert.Equal(t, ListingBanned, reload(banned.ID).Status, "banned is terminal")

	var probes []Probe
	require.NoError(t, db.Where("type = ?", "migration").Order("listing_id ASC").Find(&probes).Error)
	require.Len(t, probes, 1, "only live supply gets a migration pause probe")
	assert.EqualValues(t, ghost.ID, probes[0].ListingID)
	for _, probe := range probes {
		assert.False(t, probe.OK)
		assert.Equal(t, poolMigrationFailReason, probe.Detail)
	}
}

// TestSeedCatalogCoversCommonModels pins the 2026-10-25 catalog import: every
// newly seeded common model must have an origin price book, a verified
// qualification on its origin channel, and an identity upstream mapping, so
// the square can advertise it and sellers can list it without admin edits.
func TestSeedCatalogCoversCommonModels(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)
	seedPool(t, db)

	type want struct {
		model   string
		vendor  string
		input   int64
		output  int64
		cache   int64
		context int64
	}
	cases := []want{
		{"kimi-k3.1-pro", "moonshot", 13_000_000, 68_000_000, 1_300_000, 1048576},
		{"kimi-k3", "moonshot", 20_000_000, 100_000_000, 2_000_000, 1048576},
		{"kimi-k2.7-code", "moonshot", 6_500_000, 27_000_000, 1_300_000, 262144},
		{"kimi-k2.6", "moonshot", 6_500_000, 27_000_000, 1_100_000, 262144},
		{"glm-5.3", "zhipu", 8_000_000, 28_000_000, 2_000_000, 200000},
		{"glm-5.3-flash", "zhipu", 800_000, 2_800_000, 230_000, 200000},
		{"glm-5.3-flashx", "zhipu", 2_000_000, 7_000_000, 570_000, 200000},
		{"glm-5.2", "zhipu", 8_000_000, 28_000_000, 2_000_000, 200000},
		{"glm-4.7-flash", "zhipu", 0, 0, 0, 200000},
		{"minimax-m3", "minimax", 2_100_000, 8_400_000, 420_000, 512000},
		{"minimax-m3.1-flash", "minimax", 1_000_000, 4_000_000, 100_000, 512000},
		{"qwen3.8-max", "aliyun-bailian", 12_000_000, 36_000_000, 12_000_000, 1000000},
		{"qwen3.7-plus", "aliyun-bailian", 2_000_000, 8_000_000, 2_000_000, 256000},
		{"qwen3.8-flash", "aliyun-bailian", 800_000, 2_700_000, 800_000, 1000000},
		{"doubao-seed-evolving", "volcengine-ark", 6_000_000, 30_000_000, 1_200_000, 256000},
	}
	for _, tc := range cases {
		t.Run(tc.model, func(t *testing.T) {
			m, ok := ModelPoolByName(db, tc.model)
			require.True(t, ok, "model must be seeded")
			assert.Equal(t, tc.vendor, m.OriginVendor)
			assert.EqualValues(t, tc.context, m.ContextLength)

			pb, err := PriceAt(db, tc.model, tc.vendor, TierFlat, time.Now())
			require.NoError(t, err, "origin price book must exist")
			assert.EqualValues(t, tc.input, pb.InputMicroPerMTok)
			assert.EqualValues(t, tc.output, pb.OutputMicroPerMTok)
			assert.EqualValues(t, tc.cache, pb.CacheReadMicroPerMTok)

			cm, ok := VerifiedChannelModelFor(db, tc.vendor, tc.model)
			require.True(t, ok, "verified qualification must exist")
			assert.EqualValues(t, 1000, cm.CoefficientMilli)
			assert.Equal(t, tc.model, cm.UpstreamModel, "official upstream id is the standard name")

			qualified, mapped := ChannelModelFor(db, tc.vendor, tc.model)
			assert.True(t, mapped)
			assert.Equal(t, tc.model, qualified.UpstreamModel)
		})
	}
}

// TestSeedEmbeddingModelsAndUpgrade pins the Alibaba Bailian embedding seed
// contract: a fresh database and an existing database seeded before these
// models existed both end up with the models, input-only price books and
// verified aliyun-bailian qualifications, while existing rows (including
// operator edits) are never overwritten and a repeat seed is a no-op.
func TestSeedEmbeddingModelsAndUpgrade(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)

	embeddingModels := []string{"text-embedding-v4", "text-embedding-v3"}
	// Simulate a database from before the embedding seeds: drop the new rows.
	for _, model := range embeddingModels {
		require.NoError(t, db.Where("name = ?", model).Delete(&ModelPool{}).Error)
		require.NoError(t, db.Where("model = ?", model).Delete(&ChannelModel{}).Error)
		require.NoError(t, db.Where("model = ? AND vendor = ?", model, "aliyun-bailian").
			Delete(&PriceBook{}).Error)
	}
	// Operator edits written before the upgrade must survive the reseed.
	require.NoError(t, db.Model(&ModelPool{}).Where("name = ?", "qwen3.8-max").
		Updates(map[string]any{"context_length": 123456, "capabilities": `["text"]`}).Error)
	require.NoError(t, db.Model(&PriceBook{}).
		Where("model = ? AND vendor = ?", "qwen3.8-flash", "aliyun-bailian").
		Updates(PriceBook{InputMicroPerMTok: 999}).Error)

	require.NoError(t, SeedPrices(db))
	require.NoError(t, SeedModelChannelPool(db))
	require.NoError(t, SeedModelChannelPool(db), "the additive seed is idempotent")

	embedEffective := shTime(2026, time.October, 1, 0, 0, 0)
	for _, model := range embeddingModels {
		row, ok := ModelPoolByName(db, model)
		require.True(t, ok, "missing seeded embedding model %s", model)
		assert.Equal(t, "aliyun-bailian", row.OriginVendor)
		assert.EqualValues(t, 8192, row.ContextLength, "single-line input limit is 8,192 tokens")
		assert.Equal(t, []string{CapabilityEmbedding}, parseModelCapabilities(row.Capabilities))
		assert.Equal(t, PoolStatusActive, row.Status)
		assert.NotEmpty(t, row.VerifyPrompt, "embedding fingerprints compare the shared prompt")

		standard, ok := ModelPoolResolveAlias(db, strings.ToUpper(model))
		require.True(t, ok, "standard names resolve case-insensitively")
		assert.Equal(t, model, standard)

		pb, err := PriceAt(db, model, "aliyun-bailian", TierFlat, shTime(2026, time.December, 19, 12, 0, 0))
		require.NoError(t, err, "price book must cover %s", model)
		assert.Equal(t, int64(1), pb.Version)
		assert.EqualValues(t, 500_000, pb.InputMicroPerMTok, "¥0.5 per million input tokens = 500,000 微元/M")
		assert.Zero(t, pb.OutputMicroPerMTok)
		assert.Zero(t, pb.CacheReadMicroPerMTok)
		assert.Zero(t, pb.CacheWriteMicroPerMTok)
		assert.True(t, pb.EffectiveAt.Equal(embedEffective))

		cm, ok := VerifiedChannelModelFor(db, "aliyun-bailian", model)
		require.True(t, ok, "verified qualification must exist for %s", model)
		assert.EqualValues(t, 1000, cm.CoefficientMilli)
		assert.Equal(t, model, cm.UpstreamModel, "official upstream id is the standard name")
	}
	assert.EqualValues(t, len(modelPoolSeeds), countRows(t, db, &ModelPool{}),
		"the reseed restores exactly the missing model rows")
	assert.EqualValues(t, len(poolChannelModelSeeds), countRows(t, db, &ChannelModel{}),
		"the reseed restores exactly the missing qualification rows")

	edited, ok := ModelPoolByName(db, "qwen3.8-max")
	require.True(t, ok)
	assert.EqualValues(t, 123456, edited.ContextLength, "an existing model row is not overwritten")
	assert.Equal(t, []string{CapabilityText}, parseModelCapabilities(edited.Capabilities))
	pb, err := PriceAt(db, "qwen3.8-flash", "aliyun-bailian", TierFlat, shTime(2026, time.December, 19, 12, 0, 0))
	require.NoError(t, err)
	assert.EqualValues(t, 999, pb.InputMicroPerMTok, "an existing price row is not overwritten")
}

// TestHostedCloudSeedsStartUnverified pins the P0 seed rule: a cloud channel's
// guessed upstream id (volcengine/aliyun DeepSeek) is never sellable until an
// operator verifies it, and a restart demotes rows that were flagged verified
// without a verified_at stamp.
func TestHostedCloudSeedsStartUnverified(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)
	seedPool(t, db)

	for _, slug := range []string{"volcengine-ark", "aliyun-bailian"} {
		cm, ok := ChannelModelFor(db, slug, "deepseek-flash")
		require.True(t, ok, slug)
		assert.False(t, cm.Verified, "%s hosted DeepSeek must start unverified", slug)
		assert.Zero(t, cm.FingerprintRatio)
	}
	origin, ok := ChannelModelFor(db, "deepseek", "deepseek-flash")
	require.True(t, ok)
	assert.True(t, origin.Verified, "the origin channel keeps its seed verification")

	// Simulate the old seed (verified=true, no verified_at) and restart.
	require.NoError(t, db.Model(&ChannelModel{}).
		Where("channel_slug = ? AND model = ?", "volcengine-ark", "deepseek-flash").
		Updates(map[string]any{"verified": true, "fingerprint_ratio": 1.0, "verified_at": nil}).Error)
	require.NoError(t, SeedModelChannelPool(db))
	cm, _ := ChannelModelFor(db, "volcengine-ark", "deepseek-flash")
	assert.False(t, cm.Verified, "a legacy flag without a verification stamp is demoted")

	// A real admin verification survives later restarts.
	now := time.Now()
	require.NoError(t, db.Model(&ChannelModel{}).
		Where("channel_slug = ? AND model = ?", "volcengine-ark", "deepseek-flash").
		Updates(map[string]any{"verified": true, "verified_at": &now, "fingerprint_ratio": 1.0}).Error)
	require.NoError(t, SeedModelChannelPool(db))
	cm, _ = ChannelModelFor(db, "volcengine-ark", "deepseek-flash")
	assert.True(t, cm.Verified, "verified_at marks a real check and must not be demoted")
}

// TestModelPoolAliasActiveOnlyAndSuggestion checks that retired models stop
// resolving and that a typo gets a useful suggestion.
func TestModelPoolAliasActiveOnlyAndSuggestion(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)
	seedPool(t, db)

	got, ok := ModelPoolResolveAlias(db, "GLM5.3")
	require.True(t, ok)
	assert.Equal(t, "glm-5.3", got)

	assert.Empty(t, ModelPoolSuggestion(db, "deepseek-flash"), "exact names need no suggestion")
	assert.Equal(t, "deepseek-flash", ModelPoolSuggestion(db, "deepsek-flash"))

	require.NoError(t, db.Model(&ModelPool{}).Where("name = ?", "glm-5.3").
		Update("status", PoolStatusRetired).Error)
	_, ok = ModelPoolResolveAlias(db, "GLM5.3")
	assert.False(t, ok, "a retired model must not resolve")
	assert.Empty(t, ModelPoolSuggestion(db, "completely-unrelated-name"))
}

// TestChannelProtocolURLsRequireTLS rejects plaintext or relative upstream
// URLs, because admin-entered hosts are automatically added to egress.
func TestChannelProtocolURLsRequireTLS(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)

	base := ChannelPool{Slug: "url-test", Name: "URL test", Kind: ChannelKindOfficial, Status: PoolStatusActive}
	for _, raw := range []string{
		`{"openai":"http://evil.example.com"}`,
		`{"openai":"api.example.com/v1"}`,
		`{"openai":"https://user:pass@example.com"}`,
		`{"anthropic":"ftp://example.com"}`,
		`{"openai_embeddings":"http://evil.example.com/v1"}`,
		`{"openai_rerank":"https://user:pass@example.com"}`,
	} {
		ch := base
		ch.Protocols = raw
		_, err := ChannelPoolCreateOrUpdate(db, ch)
		assert.ErrorIs(t, err, ErrChannelPoolProtocolURL, raw)
	}

	httpsOK := base
	httpsOK.Protocols = `{"openai":"https://api.example.com/v1","anthropic":"https://api.example.com/anthropic"}`
	_, err := ChannelPoolCreateOrUpdate(db, httpsOK)
	require.NoError(t, err)

	loopbackOK := base
	loopbackOK.Slug = "url-test-local"
	loopbackOK.Protocols = `{"openai":"http://127.0.0.1:18080/v1"}`
	_, err = ChannelPoolCreateOrUpdate(db, loopbackOK)
	require.NoError(t, err, "loopback http is allowed for local test servers")

	embedOK := base
	embedOK.Slug = "url-test-embed"
	embedOK.Protocols = `{"openai":"https://api.example.com/v1","openai_embeddings":"https://embed.example.com/v1","openai_rerank":"https://rerank.example.com/v1"}`
	_, err = ChannelPoolCreateOrUpdate(db, embedOK)
	require.NoError(t, err, "embeddings and rerank keys follow the same TLS rules")
}

// ChannelEndpointBases: embeddings and rerank fall back to the chat base when
// no dedicated base is configured, and an anthropic-only channel serves
// neither. A row with only dedicated keys does not silently claim chat.
func TestChannelEndpointBasesInputOnlyEndpoints(t *testing.T) {
	chatAndAnthropic := ParseChannelEndpointBases(`{"openai":"https://api.example.com","anthropic":"https://api.example.com/anthropic"}`)
	assert.Equal(t, "https://api.example.com", chatAndAnthropic.EmbeddingsBase())
	assert.Equal(t, "https://api.example.com", chatAndAnthropic.RerankBase())
	for _, kind := range []relayconstant.EndpointKind{
		relayconstant.EndpointOpenAIChat,
		relayconstant.EndpointOpenAIResponses,
		relayconstant.EndpointOpenAIEmbeddings,
		relayconstant.EndpointOpenAIRerank,
		relayconstant.EndpointOpenAIImageGeneration,
		relayconstant.EndpointOpenAIImageEdit,
		relayconstant.EndpointAnthropicMessages,
	} {
		assert.True(t, chatAndAnthropic.ServesEndpoint(kind), "a chat base serves %s", kind)
	}

	dedicated := ParseChannelEndpointBases(`{"openai":"https://api.example.com","openai_embeddings":"https://embed.example.com","openai_rerank":"https://rerank.example.com"}`)
	assert.Equal(t, "https://embed.example.com", dedicated.EmbeddingsBase(), "the dedicated base wins")
	assert.Equal(t, "https://rerank.example.com", dedicated.RerankBase(), "the dedicated base wins")
	assert.True(t, dedicated.ServesEndpoint(relayconstant.EndpointOpenAIEmbeddings))
	assert.True(t, dedicated.ServesEndpoint(relayconstant.EndpointOpenAIRerank))

	messagesOnly := ParseChannelEndpointBases(`{"anthropic":"https://api.example.com/anthropic"}`)
	assert.False(t, messagesOnly.ServesEndpoint(relayconstant.EndpointOpenAIEmbeddings))
	assert.False(t, messagesOnly.ServesEndpoint(relayconstant.EndpointOpenAIRerank))
	assert.False(t, messagesOnly.ServesEndpoint(relayconstant.EndpointOpenAIImageGeneration),
		"images use the OpenAI-compatible base, not the Anthropic base")
	assert.False(t, messagesOnly.ServesEndpoint(relayconstant.EndpointOpenAIImageEdit))

	rerankOnly := ParseChannelEndpointBases(`{"openai_rerank":"https://rerank.example.com"}`)
	assert.True(t, rerankOnly.ServesEndpoint(relayconstant.EndpointOpenAIRerank))
	assert.False(t, rerankOnly.ServesEndpoint(relayconstant.EndpointOpenAIChat))
	assert.False(t, rerankOnly.ServesEndpoint(relayconstant.EndpointOpenAIEmbeddings),
		"the embeddings base falls back only to the chat base, not to rerank")
	assert.False(t, rerankOnly.ServesEndpoint(relayconstant.EndpointOpenAIImageGeneration),
		"the images base falls back only to the chat base, not to rerank")

	legacyEmpty := ParseChannelEndpointBases(`{}`)
	assert.True(t, legacyEmpty.ServesEndpoint(relayconstant.EndpointOpenAIEmbeddings),
		"rows written before the endpoint split stay unrestricted")
	assert.True(t, legacyEmpty.ServesEndpoint(relayconstant.EndpointOpenAIRerank))
	assert.True(t, legacyEmpty.ServesEndpoint(relayconstant.EndpointOpenAIImageGeneration))
}

// Gemini generateContent is converted to the OpenAI-compatible chat endpoint,
// so it is served only by channels that have a chat base. A messages-only
// channel cannot serve it; a legacy row without endpoint data stays
// unrestricted like it does for the other endpoints.
func TestChannelEndpointBasesGeminiGenerateContent(t *testing.T) {
	chat := ParseChannelEndpointBases(`{"openai":"https://api.example.com"}`)
	assert.True(t, chat.ServesEndpoint(relayconstant.EndpointGeminiGenerateContent))

	dedicated := ParseChannelEndpointBases(`{"openai_chat":"https://chat.example.com/v1"}`)
	assert.True(t, dedicated.ServesEndpoint(relayconstant.EndpointGeminiGenerateContent),
		"the chat endpoint base serves Gemini through conversion")

	messagesOnly := ParseChannelEndpointBases(`{"anthropic":"https://api.example.com/anthropic"}`)
	assert.False(t, messagesOnly.ServesEndpoint(relayconstant.EndpointGeminiGenerateContent))

	legacyEmpty := ParseChannelEndpointBases(`{}`)
	assert.True(t, legacyEmpty.ServesEndpoint(relayconstant.EndpointGeminiGenerateContent),
		"rows written before the endpoint split stay unrestricted")
}
