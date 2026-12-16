package marketplace

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func (f *recordFixture) post(t *testing.T, path string, userID int64, body string) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, path, bytes.NewBufferString(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Test-User-Id", strconv.FormatInt(userID, 10))
	f.engine.ServeHTTP(w, req)
	return w
}

// TestReportUsageRecord pins the buyer report closed loop: ownership scoping
// (other buyers request ids answer 404), per-request idempotency, the probe
// row contents and the duplicate marker.
func TestReportUsageRecord(t *testing.T) {
	f := newRecordFixture(t)
	seedRequest(t, f.db, Request{
		RequestID: "rep-req-1", BuyerUserID: 7, BuyerTokenID: 70, SellerID: 9,
		ListingID: 42, ChannelID: 3, Model: "deepseek-flash", Source: RequestSourceMarket,
	})

	// Another buyer's request id answers 404, never revealing existence.
	w := f.post(t, "/api/marketplace/records/usage/rep-req-1/report", 8, `{"reason":"bad output"}`)
	assert.Equal(t, http.StatusNotFound, w.Code)

	// Missing reason is a 400.
	w = f.post(t, "/api/marketplace/records/usage/rep-req-1/report", 7, `{"reason":"  "}`)
	assert.Equal(t, http.StatusBadRequest, w.Code)

	// The owner reports successfully and exactly one probe row lands.
	w = f.post(t, "/api/marketplace/records/usage/rep-req-1/report", 7, `{"reason":"garbled response"}`)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	var probes []Probe
	require.NoError(t, f.db.Where("type = ?", ProbeTypeReport).Find(&probes).Error)
	require.Len(t, probes, 1)
	assert.Equal(t, int64(42), probes[0].ListingID)
	assert.False(t, probes[0].OK)
	assert.Contains(t, probes[0].Detail, "rep-req-1")
	assert.Contains(t, probes[0].Detail, "garbled response")

	// A repeat report is an idempotent success without a second row.
	w = f.post(t, "/api/marketplace/records/usage/rep-req-1/report", 7, `{"reason":"still broken"}`)
	require.Equal(t, http.StatusOK, w.Code)
	body := decodeAPIBody(t, w)
	assert.Equal(t, true, apiData(t, body)["duplicate"])
	var count int64
	f.db.Model(&Probe{}).Where("type = ?", ProbeTypeReport).Count(&count)
	assert.Equal(t, int64(1), count)
}

func seedClosureSeller(t *testing.T, db *gorm.DB) {
	t.Helper()
	require.NoError(t, db.Create(&Seller{UserID: 5, Status: SellerStatusActive, RealNameStatus: "verified", AgreementVersion: "v1"}).Error)
}

// TestCloseSellerGuards is the table-driven precondition matrix of the
// self-service closure: each blocking state must answer with its dedicated
// error before anything is archived or wiped.
func TestCloseSellerGuards(t *testing.T) {
	cases := []struct {
		name string
		seed func(t *testing.T, db *gorm.DB)
		want error
	}{
		{
			name: "live listing blocks closure",
			seed: func(t *testing.T, db *gorm.DB) {
				require.NoError(t, db.Create(&Listing{SellerID: 5, ChannelID: 30, Vendor: "deepseek", Status: ListingLive, MultiplierMilli: 1000}).Error)
			},
			want: ErrSellerCloseTraffic,
		},
		{
			name: "canary listing blocks closure",
			seed: func(t *testing.T, db *gorm.DB) {
				require.NoError(t, db.Create(&Listing{SellerID: 5, ChannelID: 30, Vendor: "deepseek", Status: ListingCanary, MultiplierMilli: 1000}).Error)
			},
			want: ErrSellerCloseTraffic,
		},
		{
			name: "pending ledger blocks closure",
			seed: func(t *testing.T, db *gorm.DB) {
				require.NoError(t, db.Create(&LedgerEntry{
					RequestID: "close-req-1", EntryType: EntrySellerCredit,
					Account: SellerAccount(5), Status: LedgerPending, AmountMicro: 1000,
				}).Error)
			},
			want: ErrSellerClosePendingLedger,
		},
		{
			name: "pending payout blocks closure",
			seed: func(t *testing.T, db *gorm.DB) {
				require.NoError(t, db.Create(&Payout{SellerID: 5, Status: PayoutPending, AmountMicro: MinPayoutMicro}).Error)
			},
			want: ErrSellerCloseActivePayout,
		},
		{
			name: "approved payout blocks closure",
			seed: func(t *testing.T, db *gorm.DB) {
				require.NoError(t, db.Create(&Payout{SellerID: 5, Status: PayoutApproved, AmountMicro: MinPayoutMicro}).Error)
			},
			want: ErrSellerCloseActivePayout,
		},
		{
			name: "withdrawable balance blocks closure",
			seed: func(t *testing.T, db *gorm.DB) {
				require.NoError(t, db.Create(&LedgerEntry{
					RequestID: "close-req-2", EntryType: EntrySellerCredit,
					Account: SellerAccount(5), Status: LedgerAvailable, AmountMicro: 5000,
				}).Error)
			},
			want: ErrSellerCloseBalance,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			db := newTestDB(t)
			migrateAll(t, db)
			seedClosureSeller(t, db)
			tc.seed(t, db)
			err := CloseSeller(db, 5)
			require.ErrorIs(t, err, tc.want)
			var seller Seller
			require.NoError(t, db.Where("user_id = ?", 5).Take(&seller).Error)
			assert.Equal(t, SellerStatusActive, seller.Status, "a rejected closure must not change the status")
		})
	}
}

// TestCloseSellerSuccess pins the settlement transaction: listings paused,
// custodian ciphertexts wiped, status flipped, and idempotency on repeat.
func TestCloseSellerSuccess(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)
	// The upstream channels table is not part of the marketplace test
	// migrations (production shares the primary database where it always
	// exists); a minimal stand-in covers the key-blanking update.
	require.NoError(t, db.Exec("CREATE TABLE channels (id INTEGER PRIMARY KEY, key TEXT)").Error)
	seedClosureSeller(t, db)
	require.NoError(t, db.Create(&Listing{SellerID: 5, ChannelID: 30, Vendor: "deepseek", Status: ListingPaused, MultiplierMilli: 1000,
		KeyCiphertext:            []byte("secret-cipher"),
		OAuthCiphertext:          []byte("refresh-token-cipher"),
		PendingHeadersCiphertext: []byte("pending-header-cipher")}).Error)

	require.NoError(t, CloseSeller(db, 5))

	var seller Seller
	require.NoError(t, db.Where("user_id = ?", 5).Take(&seller).Error)
	assert.Equal(t, SellerStatusClosed, seller.Status)
	var listing Listing
	require.NoError(t, db.Where("seller_id = ?", 5).Take(&listing).Error)
	assert.Empty(t, listing.KeyCiphertext, "the custodian ciphertext must be wiped")
	assert.Empty(t, listing.OAuthCiphertext, "the WorkBuddy refresh token must be wiped")
	assert.Empty(t, listing.PendingHeadersCiphertext, "pending header credentials must be wiped")

	// Closing twice is an idempotent no-op.
	require.NoError(t, CloseSeller(db, 5))

	// A missing seller answers ErrSellerNotFound.
	require.ErrorIs(t, CloseSeller(db, 999), ErrSellerNotFound)
}
