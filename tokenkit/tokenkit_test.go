package tokenkit

import (
	"math/rand"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tiktoken-go/tokenizer/codec"
)

func TestModelFamily(t *testing.T) {
	for _, tc := range []struct {
		model  string
		family Family
	}{
		{"claude-3-5-sonnet-20240620", FamilyClaude},
		{"claude-sonnet-4-20250514", FamilyClaude},
		{"claude-sonnet-4-5-20250929", FamilyClaude},
		{"claude-haiku-4-5", FamilyClaude},
		{"claude-sonnet-4-6", FamilyClaude},
		// Claude Opus 4.7 introduced the tokenizer every later Claude model uses.
		{"claude-opus-4-7", FamilyClaude47},
		{"claude-opus-4-7@20260416", FamilyClaude47},
		{"us.anthropic.claude-opus-4-7-v1:0", FamilyClaude47},
		{"claude-sonnet-5", FamilyClaude47},
		{"claude-fable-5-1", FamilyClaude47},
		{"Claude-Opus-5-5", FamilyClaude47},
		{"claude-mythos-preview", FamilyClaude47},
		{"gemini-3.7-flash", FamilyGemini},
		{"gpt-5.6-sol", FamilyOpenAI},
		{"gpt-6-astra", FamilyOpenAI},
		{"o3-mini", FamilyOpenAI},
		{"deepseek-v4", FamilyUnknown},
	} {
		assert.Equal(t, tc.family, ModelFamily(tc.model), tc.model)
	}
}

func TestEstimateUsesFamilyWeights(t *testing.T) {
	const text = "func main() {\n\tfmt.Println(\"统计 token\", 42)\n}\nSee https://example.com/a?b=1"
	require.NotEqual(t, EstimateFamily(FamilyClaude, text), EstimateFamily(FamilyClaude47, text))

	assert.Equal(t, EstimateFamily(FamilyClaude, text), Estimate("claude-haiku-4-5", text))
	assert.Equal(t, EstimateFamily(FamilyClaude47, text), Estimate("claude-sonnet-5", text))
	assert.Equal(t, EstimateFamily(FamilyUnknown, text), Estimate("deepseek-v4", text))
	assert.Equal(t, EstimateFamily(FamilyUnknown, text), EstimateFamily("other", text))
	assert.Zero(t, Estimate("claude-sonnet-5", ""))
}

func TestCountUsesTiktokenForOpenAIModels(t *testing.T) {
	const text = "大语言模型按 token 计费；Large language models bill by token. 🙂"
	o200k, _ := codec.NewO200kBase().Count(text)
	cl100k, _ := codec.NewCl100kBase().Count(text)
	require.NotEqual(t, o200k, cl100k)

	assert.Equal(t, o200k, Count("gpt-5.6-sol", text))
	assert.Equal(t, o200k, Count("gpt-6-astra", text))
	assert.Equal(t, o200k, Count("gpt-4o-mini", text))
	assert.Equal(t, cl100k, Count("gpt-4", text))
	assert.Equal(t, cl100k, Count("gpt-3.5-turbo", text))
	assert.Equal(t, Estimate("claude-sonnet-5", text), Count("claude-sonnet-5", text))
}

// Long runs without separators are cut before encoding so BPE stays linear;
// ordinary text is counted exactly and cut runs stay within 0.5%.
func TestCountCutsOnlyLongRuns(t *testing.T) {
	encoder := codec.NewO200kBase()
	ordinary := strings.Repeat("func main() {\n\tfmt.Println(\"统计 token，按模型计费。\", 42)\n}\n| a | b |\n|---|---|\n", 200)
	want, _ := encoder.Count(ordinary)
	assert.Equal(t, want, Count("gpt-5.6-sol", ordinary))

	rng := rand.New(rand.NewSource(1))
	var cjk strings.Builder
	for range 5000 {
		cjk.WriteRune(rune(0x4E00 + rng.Intn(0x9FA5-0x4E00)))
	}
	for _, text := range []string{cjk.String(), strings.Repeat("token", 2000), "a" + strings.Repeat(" ", 10000) + "b", strings.Repeat("=", 10000)} {
		exact, _ := encoder.Count(text)
		assert.InEpsilon(t, exact, Count("gpt-5.6-sol", text), 0.005)
	}
}

// deterministicTextCorpus generates adversarial text from a fixed-seed
// generator over the rune classes EstimateFamily treats differently: Latin and
// digit runs, CJK, emoji, math symbols, URL delimiters, and whitespace. The
// fixed seed keeps every estimation invariant reproducible without a fuzz run.
func deterministicTextCorpus() []string {
	corpus := []string{
		"",
		" ",
		"\n\t\r",
		"a",
		"ab",
		"123",
		"中文",
		"日本語 한국어",
		"🙂🚀",
		"∑∫√∞",
		"https://example.com/a?b=1&c=2",
		"a" + strings.Repeat(" ", 32) + "b",
		string([]byte{0xff, 0xfe, 0x00, 0x01}),
		strings.Repeat("中", 100),
		strings.Repeat("a", 100),
		strings.Repeat("🙂", 100),
	}
	rng := rand.New(rand.NewSource(7))
	runes := []rune{'a', 'Z', '0', '9', ' ', '\n', '\t', '中', '日', '한', '🙂', '∑', '/', ':', '@', '.', ',', 'é'}
	for range 200 {
		var text strings.Builder
		for range rng.Intn(40) {
			text.WriteRune(runes[rng.Intn(len(runes))])
		}
		corpus = append(corpus, text.String())
	}
	return corpus
}

// TestEstimateNeverNegativeAndZeroForEmpty protects the estimator as a quantity:
// an empty text costs nothing and no input, including invalid UTF-8, control
// bytes, and extreme runes, may produce a negative count that would corrupt a
// token budget or quota pre-consume.
func TestEstimateNeverNegativeAndZeroForEmpty(t *testing.T) {
	families := []Family{FamilyOpenAI, FamilyClaude, FamilyClaude47, FamilyGemini, FamilyUnknown}
	extra := []string{string([]byte{0xff}), "\x00", strings.Repeat("\uFFFD", 10), string(rune(0x10FFFF))}
	for _, family := range families {
		assert.Zero(t, EstimateFamily(family, ""), "empty text costs no tokens for %s", family)
		for _, text := range append(deterministicTextCorpus(), extra...) {
			assert.GreaterOrEqual(t, EstimateFamily(family, text), 0, "estimate for %q must never be negative", text)
		}
	}
	assert.Zero(t, Estimate("gpt-5.6-sol", ""))
	assert.Zero(t, Estimate("claude-sonnet-5", ""))
	assert.Zero(t, Estimate("gemini-3.7-flash", ""))
	assert.Zero(t, Count("gpt-5.6-sol", ""))
	assert.Zero(t, Count("claude-sonnet-5", ""))
}

// TestEstimateMonotonicInAppendedText protects the estimator's monotonicity:
// appending text can only add tokens. In particular a long run of CJK
// characters or emoji must increase the count, because those runes are priced
// per character; folding them into one Latin word would badly undercount
// non-English traffic.
func TestEstimateMonotonicInAppendedText(t *testing.T) {
	families := []Family{FamilyOpenAI, FamilyClaude, FamilyClaude47, FamilyGemini, FamilyUnknown}
	corpus := deterministicTextCorpus()
	for _, family := range families {
		for i, prefix := range corpus {
			suffix := corpus[(i*7+3)%len(corpus)]
			assert.GreaterOrEqual(t, EstimateFamily(family, prefix+suffix), EstimateFamily(family, prefix),
				"%s: appending %q must not reduce the estimate of %q", family, suffix, prefix)

			for _, run := range []string{strings.Repeat("中", 40), strings.Repeat("🙂", 40)} {
				assert.Greater(t, EstimateFamily(family, prefix+run),
					EstimateFamily(family, prefix),
					"%s: appending 40 per-character runes must increase the estimate of %q", family, prefix)
			}
		}
	}
}

// TestEstimateSubadditive protects estimation of concatenated messages: the
// estimate of two joined texts may be lower than the sum (a run can merge at
// the boundary) but never higher, so budgeting per-message estimates cannot
// under-reserve.
func TestEstimateSubadditive(t *testing.T) {
	corpus := deterministicTextCorpus()
	for _, family := range []Family{FamilyOpenAI, FamilyClaude, FamilyClaude47, FamilyGemini, FamilyUnknown} {
		for i, left := range corpus {
			right := corpus[(i*11+5)%len(corpus)]
			assert.LessOrEqual(t, EstimateFamily(family, left+right),
				EstimateFamily(family, left)+EstimateFamily(family, right),
				"%s: joined estimate must not exceed the per-part sum", family)
		}
	}
}

// TestEstimateCountsCJKAndEmojiPerCharacter protects the CJK/emoji price model:
// 100 CJK characters or emoji cost far more than 100 Latin letters, which the
// estimator folds into a single word run. This is the contract that keeps
// non-English usage from being charged as one token.
func TestEstimateCountsCJKAndEmojiPerCharacter(t *testing.T) {
	latin := strings.Repeat("a", 100)
	for _, family := range []Family{FamilyOpenAI, FamilyClaude, FamilyClaude47, FamilyGemini, FamilyUnknown} {
		assert.Greater(t, EstimateFamily(family, strings.Repeat("中", 100)), EstimateFamily(family, latin),
			"%s: CJK must be counted per character, not as one word", family)
		assert.Greater(t, EstimateFamily(family, strings.Repeat("🙂", 100)), EstimateFamily(family, latin),
			"%s: emoji must be counted per character, not as one word", family)
	}
}

// TestModelFamilyDeterministicAndCaseInsensitive protects family selection: the
// same model name always selects the same family regardless of case, vendor
// prefix, or date suffix, because the family decides both estimation weights and
// the exact-tokenizer choice in Count.
func TestModelFamilyDeterministicAndCaseInsensitive(t *testing.T) {
	cases := []struct {
		model  string
		family Family
	}{
		{"gemini-3.7-flash", FamilyGemini},
		{"us.anthropic.claude-opus-4-7-v1:0", FamilyClaude47},
		{"claude-sonnet-4-5-20250929", FamilyClaude},
		{"gpt-5.6-sol", FamilyOpenAI},
		{"o3-mini", FamilyOpenAI},
		{"deepseek-v4", FamilyUnknown},
	}
	for _, tc := range cases {
		for _, model := range []string{tc.model, strings.ToUpper(tc.model)} {
			assert.Equal(t, tc.family, ModelFamily(model), model)
			assert.Equal(t, ModelFamily(model), ModelFamily(model), "family selection must be deterministic")
		}
	}
}

// TestCountDeterministicAcrossModelCasingAndFamilies protects Count's public
// dispatch: model name casing never changes the count, non-OpenAI families
// delegate to Estimate, and no model or text combination produces a negative
// count.
func TestCountDeterministicAcrossModelCasingAndFamilies(t *testing.T) {
	text := "Large language models bill by token; 大语言模型按 token 计费。🙂"
	for _, model := range []string{"gpt-5.6-sol", "gpt-4", "gpt-3.5-turbo", "claude-sonnet-5", "gemini-3.7-flash", "deepseek-v4"} {
		assert.Equal(t, Count(model, text), Count(strings.ToUpper(model), text), "casing must not change the count for %s", model)
		assert.Equal(t, Count(model, text), Count(model, text), "count must be deterministic for %s", model)
		assert.GreaterOrEqual(t, Count(model, text), 0)
	}
	for _, model := range []string{"claude-sonnet-5", "gemini-3.7-flash", "deepseek-v4"} {
		assert.Equal(t, Estimate(model, text), Count(model, text), "%s must use the estimator family weights", model)
	}
}
