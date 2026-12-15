package marketplace

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/QuantumNous/new-api/tokenkit"
)

// Small texts are counted exactly, not sampled.
func TestEstimateTokensSampledExact(t *testing.T) {
	text := strings.Repeat("hello world ", 100)
	assert.Equal(t, tokenkit.Count("deepseek-flash", text), EstimateTokensSampled("deepseek-flash", text))
	assert.Equal(t, 0, EstimateTokensSampled("deepseek-flash", ""))
}

// Large texts are sampled from at least three segments and extrapolated; the
// estimate must stay deterministic and in a sane band around the exact count
// (§3.7: 采样至少 3 段，禁止全量同步分词).
func TestEstimateTokensSampledLarge(t *testing.T) {
	// > 3 * 16KB of repetitive prose.
	text := strings.Repeat("the quick brown fox jumps over the lazy dog. ", 3000)
	exact := tokenkit.Count("deepseek-flash", text)
	est := EstimateTokensSampled("deepseek-flash", text)
	assert.Greater(t, est, 0)
	assert.Equal(t, est, EstimateTokensSampled("deepseek-flash", text))
	// Repetitive text: the sampled estimate should be within 20% of exact.
	lo, hi := int(float64(exact)*0.8), int(float64(exact)*1.2)+1
	assert.GreaterOrEqual(t, est, lo)
	assert.LessOrEqual(t, est, hi)
}

// Mixed-content text (code-ish head, prose tail) still estimates sanely.
func TestEstimateTokensSampledMixed(t *testing.T) {
	var b strings.Builder
	b.WriteString(strings.Repeat("func f() { return x+y; } ", 2000))
	b.WriteString(strings.Repeat("lorem ipsum dolor sit amet ", 2000))
	est := EstimateTokensSampled("deepseek-flash", b.String())
	assert.Greater(t, est, 0)
}

func TestModelMaxOutputTokens(t *testing.T) {
	assert.Equal(t, int64(64<<10), ModelMaxOutputTokens("deepseek-flash"))
	assert.Equal(t, int64(64<<10), ModelMaxOutputTokens("deepseek-v4-pro"))
	assert.Equal(t, int64(64<<10), ModelMaxOutputTokens("some-future-model"))
}

// ModelMaxOutputTokensDB prefers the pool-configured ceiling, falls back to
// the hardcoded table for unpooled names and to the 64K default otherwise.
func TestModelMaxOutputTokensDB(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)

	// Pool row with an explicit small ceiling wins over everything.
	require.NoError(t, db.Create(&ModelPool{
		Name: "mini-chat", OriginVendor: "test", Status: PoolStatusActive,
		MaxOutputTokens: 4096,
	}).Error)
	assert.Equal(t, int64(4096), ModelMaxOutputTokensDB(db, "mini-chat"))

	// Alias resolution reaches the same row.
	require.NoError(t, db.Create(&ModelPool{
		Name: "alias-target", OriginVendor: "test", Status: PoolStatusActive,
		Aliases: `["Alias-Name"]`, MaxOutputTokens: 8192,
	}).Error)
	assert.Equal(t, int64(8192), ModelMaxOutputTokensDB(db, "alias-name"))

	// A pooled model without a configured ceiling uses the 64K default and
	// skips the legacy hardcoded table.
	require.NoError(t, db.Create(&ModelPool{
		Name: "pooled-plain", OriginVendor: "test", Status: PoolStatusActive,
	}).Error)
	assert.Equal(t, int64(defaultModelMaxOutputTokens), ModelMaxOutputTokensDB(db, "pooled-plain"))

	// Unpooled names keep the legacy behavior.
	assert.Equal(t, int64(64<<10), ModelMaxOutputTokensDB(db, "deepseek-flash"))
	assert.Equal(t, int64(64<<10), ModelMaxOutputTokensDB(db, "unknown-model"))

	// A nil db degrades to the pure table lookup.
	assert.Equal(t, int64(64<<10), ModelMaxOutputTokensDB(nil, "mini-chat"))
}
