package marketplace

import (
	"net/http"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type PlazaModel struct {
	Model         string   `json:"model"`
	Aliases       []string `json:"aliases"`
	OriginVendor  string   `json:"origin_vendor"`
	Vendor        string   `json:"vendor"`
	Capabilities  []string `json:"capabilities"`
	ContextLength int      `json:"context_length"`
	Status        string   `json:"status"` // active / retired
	EnablePlaza   bool     `json:"enable_plaza"`
	// Prices is the token price at the plaza multiplier. It is always present,
	// and is the zero-value object for per-call models (see PerCallPriceMicro).
	Prices squareTierPrices `json:"prices"`
	// BasePrices is the model pool base (official) price before the plaza
	// multiplier, shown struck through next to Prices. It is omitted when the
	// base cannot be priced; per-call models have no token price book and
	// always omit it.
	BasePrices *squareTierPrices `json:"base_prices,omitempty"`
	// PerCallPriceMicro is the buyer price per call in 微元/次 for per-call
	// models, with the plaza multiplier applied: the same unit price × plaza
	// multiplier as plazaPerCallPrice, rounded up once to a micro-yuan the way
	// Quote rounds per-call prices. It is omitted for token-priced models,
	// where Prices carries the price.
	PerCallPriceMicro int64 `json:"per_call_price_micro,omitempty"`
}

func RegisterPlazaRoutes(g *gin.RouterGroup) {
	g.GET("/plaza/models", listPlazaModels)
}

func listPlazaModels(c *gin.Context) {
	db, cal := squareState(c)
	if db == nil {
		return
	}

	var rows []ModelPool
	if err := db.Where("status = ? AND enable_plaza = ?", PoolStatusActive, true).
		Order("name ASC").Find(&rows).Error; err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, err)
		return
	}

	served := plazaServedModels(db)

	now := time.Now()
	items := make([]PlazaModel, 0, len(rows))

	for _, row := range rows {
		// Only list models that at least one enabled platform (non-marketplace)
		// channel can serve right now, so deleting or disabling the channels in
		// the native admin takes the model off the plaza immediately.
		if !served[row.Name] {
			continue
		}
		vendor := row.OriginVendor
		if vendor == "" {
			vendor = originVendorOf(row)
		}

		item := PlazaModel{
			Model:         row.Name,
			Aliases:       parseStringList(row.Aliases),
			OriginVendor:  vendor,
			Vendor:        vendor,
			Capabilities:  parseModelCapabilities(row.Capabilities),
			ContextLength: row.ContextLength,
			Status:        row.Status,
			EnablePlaza:   row.EnablePlaza,
		}

		if row.PerCallPriceMicro > 0 {
			// Per-call models have no token usage to price. The plaza price is
			// the per-call unit price × the plaza multiplier, quoted through the
			// same per-call path the square and the relay settle with (the same
			// formula as plazaPerCallPrice), rounded up once to a micro-yuan.
			// Prices stays the zero object and BasePrices is omitted.
			q, err := Quote(db, cal, QuoteInput{
				Model:                row.Name,
				Vendor:               vendor,
				OriginVendor:         vendor,
				CoefficientMilli:     1000,
				ModelMultiplierMilli: plazaMultiplier(row),
				At:                   now,
				ImageCount:           1,
				PerCallPriceMicro:    row.PerCallPriceMicro,
			})
			if err != nil {
				continue
			}
			item.PerCallPriceMicro = int64(q.TotalDebit)
			items = append(items, item)
			continue
		}

		// The price book is the plaza's only token price source: the displayed
		// price is base × plaza multiplier, the same function the ratios sync
		// uses.
		tierPrices, err := plazaQuote(db, cal, row, now)
		if err != nil || !plazaPriceable(tierPrices) {
			continue
		}
		item.Prices = tierPrices
		if base, err := quoteTierPrices(db, cal, row.Name, vendor, vendor, 1000, 1000, now); err == nil && plazaPriceable(base) {
			item.BasePrices = &base
		}
		items = append(items, item)
	}

	common.ApiSuccess(c, gin.H{"items": items})
}

// plazaServedModels returns the set of model names served by at least one
// enabled ability on an enabled native channel. Marketplace seller channels
// are named "mp:..." and never back the plaza.
func plazaServedModels(db *gorm.DB) map[string]bool {
	out := map[string]bool{}
	var names []string
	err := db.Table("abilities").
		Joins("JOIN channels ON channels.id = abilities.channel_id").
		Where("abilities.enabled = ? AND channels.status = ? AND channels.name NOT LIKE ?", true, 1, "mp:%").
		Distinct().Pluck("abilities.model", &names).Error
	if err != nil {
		return out
	}
	for _, n := range names {
		out[n] = true
	}
	return out
}
