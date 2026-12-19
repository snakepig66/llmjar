package marketplace

import (
	"errors"
	"fmt"
	"math"
	"math/big"
	"time"

	"github.com/QuantumNous/new-api/relaykit/dto"
	"gorm.io/gorm"
)

// MaxMultiplierMilli is the largest multiplier the plaza multiplier and the
// quote path accept: 100000 = 100x. A plaza model above this would charge more
// than 100 times its base price in one request.
const MaxMultiplierMilli int64 = 100000

// ErrNoPerCallPrice is returned when a per-call image request names a model
// whose model-pool row has no positive PerCallPriceMicro. Per-call requests
// never fall back to the token price book: a missing per-call price must fail
// loudly instead of charging by tokens the upstream never reports.
var ErrNoPerCallPrice = errors.New("marketplace: per-call price is not configured")

// QuoteInput is one request's usage snapshot for unified pricing (§3.2/§3.7).
// At is the pricing instant — the pre-freeze moment — and decides both the
// peak/off-peak tier and the price-book versions for the whole request,
// including every retry hop (§3.3). Reasoning tokens are folded into
// OutputTokens by the caller (§3.2); Quote does not distinguish them.
type QuoteInput struct {
	Model, Vendor string
	// OriginVendor is the standard model's original vendor; the official
	// price book is keyed by it (MODEL-CHANNEL-POOL §3.5). Empty falls back to
	// Vendor for pre-pool callers.
	OriginVendor string
	// CoefficientMilli is the channel-model price coefficient (1000 = official
	// price). <= 0 is treated as 1000.
	CoefficientMilli int64
	MultiplierMilli  int64 // 倍率千分值, must be 1..MaxMultiplierMilli
	// ModelMultiplierMilli is the per-model multiplier override (P4). When > 0
	// it replaces MultiplierMilli for this quote; 0 falls back to the listing
	// multiplier.
	ModelMultiplierMilli                                         int64
	At                                                           time.Time // pricing instant = pre-freeze moment (§3.3)
	InputTokens, OutputTokens, CacheReadTokens, CacheWriteTokens int64
	SearchCount, FetchCount                                      int64
	// ImageCount > 0 selects per-call image pricing: the charge is
	// ImageCount × the model's per-call price × multiplier × coefficient,
	// rounded up exactly once in big.Int. Token and tool counts are not billed
	// on this path. ImageCount == 0 keeps the token/tool pricing unchanged.
	ImageCount int64
	// CallCount > 0 selects generic per-call pricing (audio speech and
	// transcription are billed once per successful request): the charge is
	// CallCount × the model's per-call price × multiplier × coefficient,
	// rounded up exactly once in big.Int. ImageCount and CallCount are
	// mutually exclusive; the image path keeps its ImageCount behavior
	// byte-for-byte unchanged.
	CallCount int64
	// PerCallPriceMicro overrides the model-pool per-call unit price when > 0.
	// The pre-freeze pins the unit here so a settlement re-quote charges the
	// price that was frozen even if an operator edits the model pool mid-request.
	PerCallPriceMicro int64
}

// QuoteResult is the single priced outcome shared by the displayed price, the
// actual debit and the request record (§3.7) — there is no second pricing
// function.
type QuoteResult struct {
	Model, Vendor, Tier string           // Tier is the tier actually priced (flat after fallback)
	OriginVendor        string           // price-book owner used for this quote
	PriceVersion        int64            // token price-book version
	ToolPriceVersions   map[string]int64 // item -> version, only for items with count > 0
	MultiplierMilli     int64
	// ModelMultiplierMilli is the multiplier actually used: the per-model
	// override when one was supplied, otherwise the listing multiplier.
	ModelMultiplierMilli              int64
	CoefficientMilli                  int64
	TokenDebit, ToolDebit, TotalDebit Micro
	OfficialCost                      Micro // same usage at multiplier 1000, for 省了多少 (§3.8)
	// PerCallPriceMicro and ImageCount are set on per-call image quotes (0 on
	// token/tool quotes). The record's ToolDebit carries the per-call charge.
	PerCallPriceMicro int64
	ImageCount        int64
	// CallCount is set on generic per-call quotes (audio); ImageCount stays 0
	// and ToolDebit carries the per-call charge, matching the image path.
	CallCount int64
}

// Quote prices one request at instant in.At (§3.2–§3.4):
//
//	TokenDebit = ceil((in·P_in + out·P_out + cr·P_cr + cw·P_cw) · mult / (1e6 · 1000))
//	ToolDebit  = ceil((search·U_search + fetch·U_fetch) · mult / 1000)
//
// where P_* are the official 微元/百万tokens prices and U_* the official
// 微元/次 unit prices. Each component is rounded up exactly once; the
// intermediate products exceed int64 (tokens × price × mult reaches ~1e20),
// so the arithmetic is exact math/big. OfficialCost is the same usage priced
// at mult = 1000. A tool item with count > 0 but no covering price row fails
// with ErrNoPrice — the caller strips unpriceable tools before relaying
// (§3.4); a zero count is ignored entirely.
func Quote(db *gorm.DB, cal *Calendar, in QuoteInput) (QuoteResult, error) {
	// Two call shapes share this function: market/listing quotes pass both
	// multiplier and override and stay in 1..1000 (§3.2); the plaza quote
	// passes its price multiplier (up to 100x) as the override only, so a
	// ModelMultiplierMilli limit applies there.
	if in.ModelMultiplierMilli > 0 && in.MultiplierMilli == 0 {
		if in.ModelMultiplierMilli < 1 || in.ModelMultiplierMilli > MaxMultiplierMilli {
			return QuoteResult{}, fmt.Errorf("marketplace: multiplier milli %d out of range 1..%d", in.ModelMultiplierMilli, MaxMultiplierMilli)
		}
		return quoteWithMultiplier(db, cal, in, in.ModelMultiplierMilli)
	}
	multiplier := in.MultiplierMilli
	if in.ModelMultiplierMilli > 0 {
		multiplier = in.ModelMultiplierMilli
	}
	if multiplier < 1 || multiplier > 1000 {
		return QuoteResult{}, fmt.Errorf("marketplace: multiplier milli %d out of range 1..1000", multiplier)
	}
	return quoteWithMultiplier(db, cal, in, multiplier)
}

// quoteWithMultiplier applies one already-validated multiplier. It is the body
// of Quote, split out so the plaza quote can pass a multiplier above 1000
// without loosening the listing path's 1..1000 bound.
func quoteWithMultiplier(db *gorm.DB, cal *Calendar, in QuoteInput, multiplier int64) (QuoteResult, error) {
	if in.InputTokens < 0 || in.OutputTokens < 0 || in.CacheReadTokens < 0 || in.CacheWriteTokens < 0 ||
		in.SearchCount < 0 || in.FetchCount < 0 {
		return QuoteResult{}, fmt.Errorf("%w: quote input counts must be non-negative", ErrMoneyNegative)
	}
	if in.ImageCount < 0 || in.ImageCount > dto.MaxImageN {
		return QuoteResult{}, fmt.Errorf("marketplace: image count %d out of range 1..%d", in.ImageCount, dto.MaxImageN)
	}
	if in.CallCount < 0 || in.CallCount > dto.MaxImageN {
		return QuoteResult{}, fmt.Errorf("marketplace: call count %d out of range 1..%d", in.CallCount, dto.MaxImageN)
	}
	if in.ImageCount > 0 && in.CallCount > 0 {
		return QuoteResult{}, fmt.Errorf("%w: image count and call count are mutually exclusive", ErrMoneyNegative)
	}
	origin := in.OriginVendor
	if origin == "" {
		origin = in.Vendor
	}
	coefficient := in.CoefficientMilli
	if coefficient <= 0 {
		coefficient = 1000
	}
	if in.ImageCount > 0 || in.CallCount > 0 {
		return quotePerCall(db, in, multiplier, origin, coefficient)
	}
	pb, err := PriceAt(db, in.Model, origin, cal.TierAt(in.At), in.At)
	if err != nil {
		return QuoteResult{}, err
	}

	toolVersions := make(map[string]int64, 2)
	var searchUnit, fetchUnit int64
	if in.SearchCount > 0 {
		unit, version, err := PerCallPriceAt(db, origin, ToolItemSearch, in.At)
		if err != nil {
			return QuoteResult{}, err
		}
		searchUnit = unit
		toolVersions[ToolItemSearch] = version
	}
	if in.FetchCount > 0 {
		unit, version, err := PerCallPriceAt(db, origin, ToolItemFetch, in.At)
		if err != nil {
			return QuoteResult{}, err
		}
		fetchUnit = unit
		toolVersions[ToolItemFetch] = version
	}

	tokenParts := [][2]int64{
		{in.InputTokens, pb.InputMicroPerMTok},
		{in.OutputTokens, pb.OutputMicroPerMTok},
		{in.CacheReadTokens, pb.CacheReadMicroPerMTok},
		{in.CacheWriteTokens, pb.CacheWriteMicroPerMTok},
	}
	toolParts := [][2]int64{
		{in.SearchCount, searchUnit},
		{in.FetchCount, fetchUnit},
	}
	tokenDebit, err := ceilScaledSum(tokenParts, multiplier*coefficient, MicroPerMillionTokens*1000*1000)
	if err != nil {
		return QuoteResult{}, err
	}
	toolDebit, err := ceilScaledSum(toolParts, multiplier*coefficient, 1000*1000)
	if err != nil {
		return QuoteResult{}, err
	}
	officialToken, err := ceilScaledSum(tokenParts, 1000, MicroPerMillionTokens*1000)
	if err != nil {
		return QuoteResult{}, err
	}
	officialTool, err := ceilScaledSum(toolParts, 1000, 1000)
	if err != nil {
		return QuoteResult{}, err
	}
	if int64(tokenDebit) > math.MaxInt64-int64(toolDebit) {
		return QuoteResult{}, ErrMoneyOverflow
	}
	if int64(officialToken) > math.MaxInt64-int64(officialTool) {
		return QuoteResult{}, ErrMoneyOverflow
	}
	return QuoteResult{
		Model:                in.Model,
		Vendor:               in.Vendor,
		OriginVendor:         origin,
		Tier:                 pb.Tier,
		PriceVersion:         pb.Version,
		ToolPriceVersions:    toolVersions,
		MultiplierMilli:      multiplier,
		ModelMultiplierMilli: multiplier,
		CoefficientMilli:     coefficient,
		TokenDebit:           tokenDebit,
		ToolDebit:            toolDebit,
		TotalDebit:           tokenDebit + toolDebit,
		OfficialCost:         officialToken + officialTool,
	}, nil
}

// quotePerCall prices one per-call request (image generation/editing with
// ImageCount, or audio speech/transcription with CallCount): the billable
// count times the model pool's official per-call price, scaled by the effective
// multiplier and the channel coefficient, rounded up exactly once:
//
//	ToolDebit = ceil(count · unit · mult · coeff / (1000·1000))
//
// and OfficialCost is the same count at multiplier 1000 and coefficient 1000
// (count · unit). All arithmetic is exact math/big: count is bounded by
// dto.MaxImageN and unit/mult/coefficient by their validation, so the only
// failure mode is an amount that cannot be represented in int64. The token
// price book is never consulted on this path.
func quotePerCall(db *gorm.DB, in QuoteInput, multiplier int64, origin string, coefficient int64) (QuoteResult, error) {
	count := in.CallCount
	if in.ImageCount > 0 {
		count = in.ImageCount
	}
	unit := in.PerCallPriceMicro
	if unit <= 0 {
		pool, ok := ModelPoolByName(db, in.Model)
		if !ok || pool.PerCallPriceMicro <= 0 {
			return QuoteResult{}, fmt.Errorf("%w: model %s", ErrNoPerCallPrice, in.Model)
		}
		unit = pool.PerCallPriceMicro
	}
	official := new(big.Int).Mul(big.NewInt(count), big.NewInt(unit))
	scaled := new(big.Int).Mul(official, big.NewInt(multiplier))
	scaled.Mul(scaled, big.NewInt(coefficient))
	q, r := new(big.Int).QuoRem(scaled, big.NewInt(1000*1000), new(big.Int))
	if r.Sign() > 0 {
		q.Add(q, big.NewInt(1))
	}
	if !q.IsInt64() || !official.IsInt64() {
		return QuoteResult{}, ErrMoneyOverflow
	}
	debit := Micro(q.Int64())
	res := QuoteResult{
		Model:                in.Model,
		Vendor:               in.Vendor,
		OriginVendor:         origin,
		Tier:                 TierFlat,
		MultiplierMilli:      multiplier,
		ModelMultiplierMilli: multiplier,
		CoefficientMilli:     coefficient,
		TokenDebit:           0,
		ToolDebit:            debit,
		TotalDebit:           debit,
		OfficialCost:         Micro(official.Int64()),
		PerCallPriceMicro:    unit,
	}
	if in.ImageCount > 0 {
		res.ImageCount = count
	} else {
		res.CallCount = count
	}
	return res, nil
}

// ceilScaledSum returns ceil((Σ countᵢ·priceᵢ) · mult / den) for non-negative
// counts, prices and mult and a positive den, rounding up exactly once. Exact
// big-integer arithmetic keeps the ~1e20 intermediate products lossless; it
// runs only a handful of times per request, so the cost is irrelevant.
func ceilScaledSum(parts [][2]int64, mult int64, den int64) (Micro, error) {
	sum := new(big.Int)
	for _, p := range parts {
		sum.Add(sum, new(big.Int).Mul(big.NewInt(p[0]), big.NewInt(p[1])))
	}
	sum.Mul(sum, big.NewInt(mult))
	q, r := new(big.Int).QuoRem(sum, big.NewInt(den), new(big.Int))
	if r.Sign() > 0 {
		q.Add(q, big.NewInt(1))
	}
	if !q.IsInt64() {
		return 0, ErrMoneyOverflow
	}
	return Micro(q.Int64()), nil
}
