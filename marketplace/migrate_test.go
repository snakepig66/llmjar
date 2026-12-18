package marketplace

import (
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/QuantumNous/new-api/model"
)

func TestMigrateCreatesTables(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)
	// The model/channel pool is migrated by its own Init step; the table
	// assertion below covers all three pool tables.
	require.NoError(t, MigrateModelChannelPool(db))

	want := []string{
		"mp_sellers",
		"mp_price_books",
		"mp_per_call_prices",
		"mp_holidays",
		"mp_listings",
		"mp_listing_groups",
		"mp_listing_models",
		"mp_probes",
		"mp_key_prefs",
		"mp_key_models",
		"mp_requests",
		"mp_response_bindings",
		"mp_affinity_bindings",
		"mp_ledger",
		"mp_payouts",
		"mp_channel_model_map",
		"mp_models",
		"mp_channels",
		"mp_channel_models",
		"mp_notifications",
		"mp_notify_channels",
		"mp_trust_pool",
		"mp_trust_pool_audit",
		"mp_trust_pool_approvals",
		"mp_ops_metrics",
		"mp_seller_channels",
		"mp_channel_endpoints",
		"mp_channel_keys",
		"mp_seller_channel_models",
		"mp_multiplier_changes",
		"mp_listing_audit",
		"mp_listing_caller_blocks",
		"mp_listing_reviews",
	}
	var tables []string
	switch db.Dialector.Name() {
	case "mysql":
		require.NoError(t, db.Raw("SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name LIKE 'mp\\_%' ORDER BY table_name").Scan(&tables).Error)
	case "postgres":
		require.NoError(t, db.Raw("SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = 'public' AND tablename LIKE 'mp\\_%' ORDER BY tablename").Scan(&tables).Error)
	default:
		require.NoError(t, db.Raw("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'mp_%' ORDER BY name").Scan(&tables).Error)
	}
	got := make(map[string]bool, len(tables))
	for _, name := range tables {
		got[name] = true
	}
	for _, name := range want {
		assert.True(t, got[name], "missing marketplace table %s", name)
	}
	assert.Len(t, tables, len(want), "exactly the %d marketplace tables of §4.2", len(want))

	// The (request_id, entry_type) unique index on mp_ledger must exist. The
	// index DDL is dialect-specific; assert the index exists and is unique via
	// the dialect's catalog instead of parsing CREATE INDEX text.
	switch db.Dialector.Name() {
	case "mysql":
		// information_schema.statistics has one row per index COLUMN, and
		// uk_mp_ledger_req_type spans two columns — count distinct index names.
		var n int64
		require.NoError(t, db.Raw("SELECT COUNT(DISTINCT index_name) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'mp_ledger' AND index_name = 'uk_mp_ledger_req_type' AND non_unique = 0").Scan(&n).Error)
		assert.EqualValues(t, 1, n, "mp_ledger must have the (request_id, entry_type) unique index")
	case "postgres":
		var n int64
		require.NoError(t, db.Raw("SELECT COUNT(*) FROM pg_catalog.pg_indexes WHERE schemaname = 'public' AND tablename = 'mp_ledger' AND indexname = 'uk_mp_ledger_req_type'").Scan(&n).Error)
		assert.EqualValues(t, 1, n, "mp_ledger must have the (request_id, entry_type) unique index")
	default:
		var indexSQL string
		require.NoError(t, db.Raw("SELECT COALESCE(sql, '') FROM sqlite_master WHERE type='index' AND name='uk_mp_ledger_req_type'").Scan(&indexSQL).Error)
		require.NotEmpty(t, indexSQL, "mp_ledger must have the (request_id, entry_type) unique index")
		assert.Contains(t, indexSQL, "UNIQUE")
		assert.Contains(t, indexSQL, "request_id")
		assert.Contains(t, indexSQL, "entry_type")
	}
}

func TestMigrateRequestTelemetryColumns(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)

	// The usage-record page reads first_token_ms / is_stream / token_group off
	// mp_requests, so the migration must create them with the documented
	// defaults on all three dialects (0 / false / '').
	require.NoError(t, db.Create(&Request{
		RequestID: "req-migrate-telemetry", BuyerUserID: 1, BuyerTokenID: 1,
		SellerID: 1, ListingID: 1, Model: "m", Tier: TierPeak, Status: RequestSuccess,
	}).Error)
	var row Request
	require.NoError(t, db.Where("request_id = ?", "req-migrate-telemetry").Take(&row).Error)
	assert.Zero(t, row.FirstTokenMs)
	assert.False(t, row.IsStream)
	assert.Empty(t, row.TokenGroup)

	// Existing columns keep their own meaning: a row may carry all three.
	require.NoError(t, db.Model(&Request{}).
		Where("request_id = ?", "req-migrate-telemetry").
		Updates(map[string]any{"first_token_ms": 812, "is_stream": true, "token_group": "vip"}).Error)
	require.NoError(t, db.Where("request_id = ?", "req-migrate-telemetry").Take(&row).Error)
	assert.EqualValues(t, 812, row.FirstTokenMs)
	assert.True(t, row.IsStream)
	assert.Equal(t, "vip", row.TokenGroup)
}

func TestUserIDWatermark(t *testing.T) {
	db := newTestDB(t)

	// Simulate upstream creating the users table.
	require.NoError(t, db.AutoMigrate(&model.User{}))

	// Probe: ensureUserIDStart's sqlite branch relies on the users DDL
	// containing AUTOINCREMENT; without it the watermark cannot persist. This
	// probe is sqlite-only — MySQL/PostgreSQL persist the watermark through
	// AUTO_INCREMENT / sequence respectively and are asserted by the id
	// checks below.
	if db.Dialector.Name() == "sqlite" {
		var ddl string
		require.NoError(t, db.Raw("SELECT COALESCE(sql, '') FROM sqlite_master WHERE type='table' AND name='users'").Scan(&ddl).Error)
		require.Contains(t, strings.ToUpper(ddl), "AUTOINCREMENT",
			"glebarez sqlite must emit AUTOINCREMENT for users.id, otherwise the id watermark premise of migrate.go does not hold")
	}

	require.NoError(t, Migrate(db))

	first := model.User{Username: "wm-first", Password: "placeholder-pass", AffCode: "wm-first"}
	require.NoError(t, db.Create(&first).Error)
	if db.Dialector.Name() == "sqlite" {
		assert.Equal(t, FirstUserID, int64(first.Id), "first user after migration gets the public numbering start")
	} else {
		assert.GreaterOrEqual(t, int64(first.Id), FirstUserID,
			"first user after migration starts at or above the public numbering start")
	}

	second := model.User{Username: "wm-second", Password: "placeholder-pass", AffCode: "wm-second"}
	require.NoError(t, db.Create(&second).Error)
	if db.Dialector.Name() == "sqlite" {
		assert.Equal(t, FirstUserID+1, int64(second.Id))
	} else {
		assert.Greater(t, int64(second.Id), int64(first.Id), "user ids must keep increasing")
	}

	require.NoError(t, Migrate(db), "Migrate must be idempotent over an existing watermark")
}

func TestUserIDWatermarkWithExistingUser(t *testing.T) {
	db := newTestDB(t)

	require.NoError(t, db.AutoMigrate(&model.User{}))
	legacy := model.User{Username: "wm-legacy", Password: "placeholder-pass", AffCode: "wm-legacy"}
	require.NoError(t, db.Create(&legacy).Error)
	require.Equal(t, 1, legacy.Id, "before migration the auto-increment starts at 1")

	require.NoError(t, Migrate(db))

	next := model.User{Username: "wm-after", Password: "placeholder-pass", AffCode: "wm-after"}
	require.NoError(t, db.Create(&next).Error)
	assert.Equal(t, FirstUserID, int64(next.Id), "existing low ids stay untouched; new ids jump to the watermark")
}

func TestMigrateIdempotent(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)
	require.NoError(t, Migrate(db))
	require.NoError(t, Migrate(db))
}

// TestFlattenPeakPrices: every (model, vendor) with an off-peak row gets one
// flat row at the off-peak price; peak/off-peak rows stay; a re-run adds
// nothing.
func TestFlattenPeakPrices(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)
	eff := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	require.NoError(t, db.Create(&PriceBook{Model: "m", Vendor: "v", Tier: TierPeak, Version: 1,
		InputMicroPerMTok: 2, OutputMicroPerMTok: 8, EffectiveAt: eff}).Error)
	require.NoError(t, db.Create(&PriceBook{Model: "m", Vendor: "v", Tier: TierOffpeak, Version: 1,
		InputMicroPerMTok: 1, OutputMicroPerMTok: 4, CacheReadMicroPerMTok: 3, CacheWriteMicroPerMTok: 5, EffectiveAt: eff}).Error)

	now := time.Date(2026, 10, 28, 2, 0, 0, 0, time.UTC)
	require.NoError(t, flattenPeakPrices(db, now))
	require.NoError(t, flattenPeakPrices(db, now.Add(time.Minute)))

	var flats []PriceBook
	require.NoError(t, db.Where("model = ? AND vendor = ? AND tier = ?", "m", "v", TierFlat).Find(&flats).Error)
	require.Len(t, flats, 1, "idempotent")
	assert.EqualValues(t, 1, flats[0].InputMicroPerMTok)
	assert.EqualValues(t, 4, flats[0].OutputMicroPerMTok)
	assert.EqualValues(t, 3, flats[0].CacheReadMicroPerMTok)
	assert.EqualValues(t, 5, flats[0].CacheWriteMicroPerMTok)
	assert.True(t, flats[0].EffectiveAt.Equal(now))

	var total int64
	require.NoError(t, db.Model(&PriceBook{}).Where("model = ?", "m").Count(&total).Error)
	assert.EqualValues(t, 3, total, "peak/off-peak history rows are kept")
}

// textDefaultColumns lists every TEXT column whose GORM tag used to carry
// default:”. MySQL rejects a default on TEXT/BLOB/JSON columns (Error 1101),
// so these columns are declared NOT NULL without a default and every write
// path passes an explicit empty string.
var textDefaultColumns = []struct {
	model   any
	table   string
	columns []string
}{
	{&Listing{}, "mp_listings", []string{"checkin_result"}},
	{&ListingModel{}, "mp_listing_models", []string{"disabled_detail", "disabled_upstream_message"}},
	{&SellerChannel{}, "mp_seller_channels", []string{"header_policy"}},
	{&ChannelEndpoint{}, "mp_channel_endpoints", []string{"timeout_config"}},
	{&ChannelKey{}, "mp_channel_keys", []string{"quota_window"}},
	{&SellerChannelModel{}, "mp_seller_channel_models", []string{"allowed_endpoints"}},
	{&MultiplierChange{}, "mp_multiplier_changes", []string{"notes"}},
	{&ListingAudit{}, "mp_listing_audit", []string{"detail"}},
	{&TrustPool{}, "mp_trust_pool", []string{
		"endpoints", "allowed_models", "quota_window_template", "deny_key_prefixes",
		"deny_paths", "error_code_table", "default_headers", "account_fingerprint_rules", "notes",
	}},
	{&TrustPoolApproval{}, "mp_trust_pool_approvals", []string{"payload", "notes"}},
	{&OpsMetric{}, "mp_ops_metrics", []string{"dimensions"}},
	{&ModelPool{}, "mp_models", []string{"capabilities", "aliases", "verify_prompt"}},
	{&ChannelPool{}, "mp_channels", []string{"protocols", "deny_paths", "deny_key_prefixes", "quota_window", "exhaustion_signature"}},
	{&ChannelModel{}, "mp_channel_models", []string{"differences"}},
	{&NotifyChannel{}, "mp_notify_channels", []string{"events"}},
}

// assertTextColumnDefaults checks the catalog for every column in
// textDefaultColumns: it must stay NOT NULL, and a database default is present
// only while simulating a legacy schema.
func assertTextColumnDefaults(t *testing.T, db *gorm.DB, wantDefault bool) {
	t.Helper()
	for _, tc := range textDefaultColumns {
		columnTypes, err := db.Migrator().ColumnTypes(tc.model)
		require.NoError(t, err)
		byName := make(map[string]gorm.ColumnType, len(columnTypes))
		for _, column := range columnTypes {
			byName[column.Name()] = column
		}
		for _, name := range tc.columns {
			column, ok := byName[name]
			require.True(t, ok, "%s.%s must exist", tc.table, name)
			nullable, ok := column.Nullable()
			require.True(t, ok, "%s.%s nullability must be reported", tc.table, name)
			assert.False(t, nullable, "%s.%s must stay NOT NULL", tc.table, name)
			_, hasDefault := column.DefaultValue()
			assert.Equal(t, wantDefault, hasDefault, "%s.%s database default presence", tc.table, name)
		}
	}
}

// seedTextDefaultRows inserts one row per affected table. Text columns left
// out of the literal below are written by GORM as ”; non-empty values are
// checked after a migration rerun or upgrade to prove nothing is lost.
func seedTextDefaultRows(t *testing.T, db *gorm.DB) {
	t.Helper()
	bucket := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	rows := []any{
		&SellerChannel{ID: 9001, SellerID: 7001, Base: "https://legacy.example/v1", KeyStrategy: KeyStrategyWeightedRoundRobin,
			Status: ListingLive, Version: 1, ConcurrencyLimit: 1, RPMLimit: 1, DailyCapMicro: 1, CumulativeCapMicro: 1},
		&Listing{ID: 9001, SellerID: 7001, ChannelID: 9001, Vendor: SeedVendorDeepSeek, Models: []string{"legacy-model"},
			MultiplierMilli: 1000, ConcurrencyLimit: 1, RPMLimit: 1, DailyCapMicro: 1, Status: ListingLive,
			KeyFingerprint: "legacy-listing-fp", Version: 1},
		&ListingModel{ListingID: 9001, Model: "legacy-model", MultiplierMilli: 1000, Enabled: true},
		&ChannelEndpoint{ChannelID: 9001, Protocol: "openai_chat"},
		&ChannelKey{ChannelID: 9001, KeyFingerprint: "legacy-key-fp", Status: ChannelKeyNormal, ConcurrencyLimit: 1, RPMLimit: 1},
		&SellerChannelModel{ChannelID: 9001, Model: "legacy-model", MultiplierMilli: 1000, Enabled: true},
		&MultiplierChange{ChannelID: 9001, Model: "legacy-model", OldMultiplierMilli: 1000, NewMultiplierMilli: 900},
		&ListingAudit{ListingID: 9001, ActorID: 7001, Action: ListingAuditAutoDisable, Detail: `{"reason":"legacy"}`},
		&TrustPool{Host: "legacy.example.com", Kind: "third_party", Trust: TrustWatch, Source: TrustSourceManual, Notes: "legacy note"},
		&TrustPoolApproval{TrustPoolID: 1, Action: TrustPoolApprovalUpdate, Status: TrustPoolApprovalPending, SubmitterID: 7001, Payload: `{"legacy":true}`},
		&OpsMetric{MetricName: "legacy_metric", MetricValue: 1, BucketTime: bucket, Dimensions: `{"legacy":1}`},
		&ModelPool{Name: "legacy-model", OriginVendor: SeedVendorDeepSeek, Status: PoolStatusActive,
			Capabilities: `["text"]`, Aliases: `["legacy-model"]`, VerifyPrompt: "ping"},
		&ChannelPool{Slug: "legacy-vendor", Name: "Legacy Vendor", Kind: "third_party", Protocols: `["openai_chat"]`, Status: PoolStatusActive},
		&ChannelModel{ChannelSlug: "legacy-vendor", UpstreamModel: "legacy-upstream", Model: "legacy-model", Status: PoolStatusActive},
		&NotifyChannel{UserID: 70001, Kind: NotifyChannelKindWebhook, TargetEncrypted: "cipher", Events: `["key_banned"]`, Enabled: true},
	}
	for _, row := range rows {
		require.NoError(t, db.Create(row).Error, "insert fixture %T", row)
	}
}

func countTextDefaultTables(t *testing.T, db *gorm.DB) map[string]int64 {
	t.Helper()
	counts := make(map[string]int64, len(textDefaultColumns))
	for _, tc := range textDefaultColumns {
		var n int64
		require.NoError(t, db.Model(tc.model).Count(&n).Error)
		counts[tc.table] = n
	}
	return counts
}

func assertTextDefaultRowsPreserved(t *testing.T, db *gorm.DB) {
	t.Helper()
	var mp ModelPool
	require.NoError(t, db.Where("name = ?", "legacy-model").Take(&mp).Error)
	assert.Equal(t, `["text"]`, mp.Capabilities)
	assert.Equal(t, `["legacy-model"]`, mp.Aliases)
	assert.Equal(t, "ping", mp.VerifyPrompt)

	var nc NotifyChannel
	require.NoError(t, db.Where("user_id = ?", 70001).Take(&nc).Error)
	assert.Equal(t, `["key_banned"]`, nc.Events)

	var audit ListingAudit
	require.NoError(t, db.Where("listing_id = ?", 9001).Take(&audit).Error)
	assert.Equal(t, `{"reason":"legacy"}`, audit.Detail)

	var listing Listing
	require.NoError(t, db.Where("id = ?", 9001).Take(&listing).Error)
	assert.Equal(t, "legacy-listing-fp", listing.KeyFingerprint)
	assert.Empty(t, listing.CheckinResult)
	var emptyCount int64
	require.NoError(t, db.Model(&Listing{}).Where("id = ? AND checkin_result = ?", 9001, "").Count(&emptyCount).Error)
	assert.EqualValues(t, 1, emptyCount, "checkin_result must be stored as an empty string, not NULL")

	var trust TrustPool
	require.NoError(t, db.Where("host = ?", "legacy.example.com").Take(&trust).Error)
	assert.Equal(t, "legacy note", trust.Notes)
	require.NoError(t, db.Model(&TrustPool{}).Where("host = ? AND endpoints = ?", "legacy.example.com", "").Count(&emptyCount).Error)
	assert.EqualValues(t, 1, emptyCount, "endpoints must be stored as an empty string, not NULL")
}

// assertTextColumnUniqueIndexes proves the unique guarantees on affected
// tables still hold after a rerun or legacy upgrade.
func assertTextColumnUniqueIndexes(t *testing.T, db *gorm.DB) {
	t.Helper()
	duplicates := []any{
		&ModelPool{Name: "legacy-model", OriginVendor: SeedVendorDeepSeek},
		&ChannelPool{Slug: "legacy-vendor", Name: "Duplicate", Kind: "third_party"},
		&ChannelModel{ChannelSlug: "legacy-vendor", UpstreamModel: "legacy-upstream", Model: "other-model"},
		&NotifyChannel{UserID: 70001, Kind: NotifyChannelKindWebhook, TargetEncrypted: "x"},
		&Listing{ID: 9002, SellerID: 7001, ChannelID: 9001, Vendor: SeedVendorDeepSeek, MultiplierMilli: 1000,
			ConcurrencyLimit: 1, RPMLimit: 1, DailyCapMicro: 1, Status: ListingLive, KeyFingerprint: "legacy-listing-fp", Version: 1},
		&ListingModel{ListingID: 9001, Model: "legacy-model", MultiplierMilli: 1000, Enabled: true},
		&ChannelEndpoint{ChannelID: 9001, Protocol: "openai_chat"},
		&ChannelKey{ChannelID: 9001, KeyFingerprint: "legacy-key-fp", Status: ChannelKeyNormal},
		&SellerChannelModel{ChannelID: 9001, Model: "legacy-model", MultiplierMilli: 1000, Enabled: true},
	}
	for _, row := range duplicates {
		assert.Error(t, db.Create(row).Error, "unique index must reject duplicate %T", row)
	}
}

// TestMigrateTextColumnsHaveNoDefault verifies that the fresh schema declares
// every formerly-defaulted TEXT column NOT NULL without a database default,
// and that a raw INSERT omitting one is rejected rather than filled by a
// hidden default.
func TestMigrateTextColumnsHaveNoDefault(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)
	require.NoError(t, Migrate(db), "Migrate must stay idempotent on the new schema")
	assertTextColumnDefaults(t, db, false)

	rawErr := db.Exec("INSERT INTO mp_notify_channels (user_id, kind, target_encrypted, enabled) VALUES (?, ?, ?, ?)",
		99001, NotifyChannelKindWebhook, "x", true).Error
	require.Error(t, rawErr, "a raw INSERT that omits a TEXT column must fail without a database default")
}

// TestMigrateRerunPreservesTextRowsAndUniqueIndexes proves that repeated
// startup migration keeps existing rows, their empty-string text values, and
// the unique indexes of the affected tables on every dialect.
func TestMigrateRerunPreservesTextRowsAndUniqueIndexes(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)
	seedTextDefaultRows(t, db)
	before := countTextDefaultTables(t, db)

	require.NoError(t, Migrate(db))
	require.NoError(t, MigrateModelChannelPool(db))
	require.NoError(t, Migrate(db))
	require.NoError(t, MigrateModelChannelPool(db))

	assert.Equal(t, before, countTextDefaultTables(t, db), "a migration rerun must not add or remove rows")
	assertTextColumnDefaults(t, db, false)
	assertTextDefaultRowsPreserved(t, db)
	assertTextColumnUniqueIndexes(t, db)
}

// applyLegacyTextDefaultsSQLite rebuilds every affected table from its current
// DDL with DEFAULT ” restored on the TEXT columns, then copies the rows back.
// This reproduces the schema of the latest released version on SQLite, which
// AutoMigrate must upgrade in place.
func applyLegacyTextDefaultsSQLite(t *testing.T, db *gorm.DB) {
	t.Helper()
	for _, tc := range textDefaultColumns {
		var ddl string
		require.NoError(t, db.Raw("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", tc.table).Scan(&ddl).Error)
		require.NotEmpty(t, ddl, "%s DDL must exist", tc.table)
		legacyDDL := ddl
		for _, column := range tc.columns {
			current := "`" + column + "` text NOT NULL"
			require.Contains(t, legacyDDL, current, "%s.%s must be TEXT NOT NULL", tc.table, column)
			legacyDDL = strings.Replace(legacyDDL, current, current+" DEFAULT ''", 1)
		}
		legacyTable := tc.table + "__legacy_defaults"
		require.NoError(t, db.Exec("ALTER TABLE `"+tc.table+"` RENAME TO `"+legacyTable+"`").Error)
		require.NoError(t, db.Exec(legacyDDL).Error)
		require.NoError(t, db.Exec("INSERT INTO `"+tc.table+"` SELECT * FROM `"+legacyTable+"`").Error)
		require.NoError(t, db.Exec("DROP TABLE `"+legacyTable+"`").Error)
	}
}

// applyLegacyTextDefaultsPostgres restores DEFAULT ” on every affected column
// of an already migrated PostgreSQL database, reproducing what an older
// release left behind.
func applyLegacyTextDefaultsPostgres(t *testing.T, db *gorm.DB) {
	t.Helper()
	for _, tc := range textDefaultColumns {
		for _, column := range tc.columns {
			require.NoError(t, db.Exec("ALTER TABLE ? ALTER COLUMN ? SET DEFAULT ''",
				clause.Table{Name: tc.table}, clause.Column{Name: column}).Error)
		}
	}
}

// TestMigrateUpgradeFromLegacyTextDefaults upgrades a database that still
// carries DEFAULT ” on the affected TEXT columns and checks that the legacy
// default is gone, existing rows survive and unique indexes still hold.
// MySQL is skipped because it rejects such a column definition in the first
// place; TestMigrateRerunPreservesTextRowsAndUniqueIndexes covers its upgrade
// path over existing data.
func TestMigrateUpgradeFromLegacyTextDefaults(t *testing.T) {
	db := newTestDB(t)
	if db.Dialector.Name() == "mysql" {
		t.Skip("MySQL cannot create TEXT columns with DEFAULT ''; legacy MySQL schemas never carried these defaults")
	}
	migrateAll(t, db)
	seedTextDefaultRows(t, db)
	before := countTextDefaultTables(t, db)

	switch db.Dialector.Name() {
	case "sqlite":
		applyLegacyTextDefaultsSQLite(t, db)
	case "postgres":
		applyLegacyTextDefaultsPostgres(t, db)
	}
	assertTextColumnDefaults(t, db, true)

	require.NoError(t, Migrate(db))
	require.NoError(t, MigrateModelChannelPool(db))
	require.NoError(t, Migrate(db))
	require.NoError(t, MigrateModelChannelPool(db))

	assertTextColumnDefaults(t, db, false)
	assert.Equal(t, before, countTextDefaultTables(t, db), "an upgrade must preserve existing rows")
	assertTextDefaultRowsPreserved(t, db)
	assertTextColumnUniqueIndexes(t, db)
}
