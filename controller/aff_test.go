package controller

import (
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/operation_setting"

	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func setupAffControllerTest(t *testing.T) *gorm.DB {
	t.Helper()
	previousDB, previousLogDB := model.DB, model.LOG_DB
	previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
	previousRedis := common.RedisEnabled
	previousBatch := common.BatchUpdateEnabled
	previousQuotaPerUnit := common.QuotaPerUnit
	previousPercent := common.InviteRebatePercent
	paymentSetting := operation_setting.GetPaymentSetting()
	previousConfirmed := paymentSetting.ComplianceConfirmed
	previousTermsVersion := paymentSetting.ComplianceTermsVersion

	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&model.User{}, &model.TopUp{}, &model.AffRebate{}, &model.Log{}))
	model.DB, model.LOG_DB = db, db
	common.SetDatabaseTypes(common.DatabaseTypeSQLite, common.DatabaseTypeSQLite)
	common.RedisEnabled = false
	common.BatchUpdateEnabled = false
	common.QuotaPerUnit = 500000
	common.InviteRebatePercent = 3
	paymentSetting.ComplianceConfirmed = true
	paymentSetting.ComplianceTermsVersion = operation_setting.CurrentComplianceTermsVersion

	t.Cleanup(func() {
		model.DB, model.LOG_DB = previousDB, previousLogDB
		common.SetDatabaseTypes(previousMain, previousLog)
		common.RedisEnabled = previousRedis
		common.BatchUpdateEnabled = previousBatch
		common.QuotaPerUnit = previousQuotaPerUnit
		common.InviteRebatePercent = previousPercent
		paymentSetting.ComplianceConfirmed = previousConfirmed
		paymentSetting.ComplianceTermsVersion = previousTermsVersion
		sqlDB, dbErr := db.DB()
		if dbErr == nil {
			require.NoError(t, sqlDB.Close())
		}
	})
	return db
}

func createAffControllerUser(t *testing.T, username string, inviterId int, status int, affQuota int, affHistoryQuota int) *model.User {
	t.Helper()
	user := &model.User{
		Username:        username,
		Password:        "unused-password-hash",
		Email:           username + "@example.com",
		Role:            common.RoleCommonUser,
		Status:          status,
		Group:           "default",
		AuthVersion:     1,
		AffCode:         username + "-aff",
		InviterId:       inviterId,
		AffQuota:        affQuota,
		AffHistoryQuota: affHistoryQuota,
		CreatedAt:       1710000000,
	}
	require.NoError(t, model.DB.Create(user).Error)
	return user
}

func createAffControllerRebate(t *testing.T, tradeNo string, inviterId int, inviteeId int, baseQuota int, rebateQuota int, percent int) {
	t.Helper()
	require.NoError(t, model.DB.Create(&model.AffRebate{
		TopUpId:     len(tradeNo),
		TradeNo:     tradeNo,
		InviterId:   inviterId,
		InviteeId:   inviteeId,
		BaseQuota:   baseQuota,
		RebateQuota: rebateQuota,
		Percent:     percent,
		CreatedAt:   1710000000,
	}).Error)
}

func callAffHandler(handler gin.HandlerFunc, target string, inviterId int) *httptest.ResponseRecorder {
	gin.SetMode(gin.TestMode)
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodGet, target, nil)
	if inviterId > 0 {
		c.Set("id", inviterId)
	}
	handler(c)
	return recorder
}

func TestGetAffInviteesScopesToAuthenticatedInviter(t *testing.T) {
	setupAffControllerTest(t)

	inviterA := createAffControllerUser(t, "inviter-a", 0, common.UserStatusEnabled, 0, 0)
	inviterB := createAffControllerUser(t, "inviter-b", 0, common.UserStatusEnabled, 0, 0)
	alice := createAffControllerUser(t, "alice123", inviterA.Id, common.UserStatusEnabled, 0, 0)
	createAffControllerUser(t, "bob", inviterA.Id, common.UserStatusDisabled, 0, 0)
	charlie := createAffControllerUser(t, "charlie", inviterA.Id, common.UserStatusEnabled, 0, 0)
	dave := createAffControllerUser(t, "dave", inviterB.Id, common.UserStatusEnabled, 0, 0)

	createAffControllerRebate(t, "CTRL-1", inviterA.Id, alice.Id, 5_000_000, 150_000, 3)
	createAffControllerRebate(t, "CTRL-2", inviterA.Id, alice.Id, 2_000_000, 60_000, 3)
	createAffControllerRebate(t, "CTRL-3", inviterA.Id, charlie.Id, 1_000_000, 0, 0)
	createAffControllerRebate(t, "CTRL-4", inviterB.Id, dave.Id, 9_000_000, 270_000, 3)

	// inviter_id/user_id query parameters must be ignored: the inviter comes
	// only from the authenticated session.
	recorder := callAffHandler(GetAffInvitees, "/api/user/aff/invitees?p=1&page_size=10&inviter_id="+strconv.Itoa(inviterB.Id)+"&user_id="+strconv.Itoa(inviterB.Id), inviterA.Id)
	require.Equal(t, http.StatusOK, recorder.Code)
	var response struct {
		Success bool   `json:"success"`
		Message string `json:"message"`
		Data    struct {
			Page         int     `json:"page"`
			PageSize     int     `json:"page_size"`
			Total        int     `json:"total"`
			QuotaPerUnit float64 `json:"quota_per_unit"`
			Items        []struct {
				Alias            string  `json:"alias"`
				RegisteredAt     int64   `json:"registered_at"`
				Status           string  `json:"status"`
				TopupStatus      string  `json:"topup_status"`
				TopupCount       int64   `json:"topup_count"`
				TotalTopupQuota  int64   `json:"total_topup_quota"`
				TotalTopupAmount float64 `json:"total_topup_amount"`
			} `json:"items"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	require.True(t, response.Success)
	assert.Equal(t, 1, response.Data.Page)
	assert.Equal(t, 10, response.Data.PageSize)
	assert.Equal(t, 3, response.Data.Total)
	assert.Equal(t, 500000.0, response.Data.QuotaPerUnit)
	require.Len(t, response.Data.Items, 3)

	assert.Equal(t, "c***e", response.Data.Items[0].Alias)
	assert.Equal(t, int64(1710000000), response.Data.Items[0].RegisteredAt)
	assert.Equal(t, "enabled", response.Data.Items[0].Status)
	assert.Equal(t, "topped_up", response.Data.Items[0].TopupStatus)
	assert.Equal(t, int64(1), response.Data.Items[0].TopupCount)
	assert.Equal(t, int64(1_000_000), response.Data.Items[0].TotalTopupQuota)
	assert.Equal(t, 2.0, response.Data.Items[0].TotalTopupAmount)

	assert.Equal(t, "b***b", response.Data.Items[1].Alias)
	assert.Equal(t, "disabled", response.Data.Items[1].Status)
	assert.Equal(t, "no_topup", response.Data.Items[1].TopupStatus)
	assert.Equal(t, int64(0), response.Data.Items[1].TotalTopupQuota)

	assert.Equal(t, "a***3", response.Data.Items[2].Alias)
	assert.Equal(t, int64(2), response.Data.Items[2].TopupCount)
	assert.Equal(t, int64(7_000_000), response.Data.Items[2].TotalTopupQuota)
	assert.Equal(t, 14.0, response.Data.Items[2].TotalTopupAmount)

	body := recorder.Body.String()
	for _, sensitive := range []string{"alice123", "bob", "charlie", "dave", "@example.com", "inviter-b"} {
		assert.NotContains(t, body, sensitive)
	}

	secondPage := callAffHandler(GetAffInvitees, "/api/user/aff/invitees?p=2&page_size=2", inviterA.Id)
	var secondResponse struct {
		Data struct {
			Total int `json:"total"`
			Items []struct {
				Alias string `json:"alias"`
			} `json:"items"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(secondPage.Body.Bytes(), &secondResponse))
	assert.Equal(t, 3, secondResponse.Data.Total)
	require.Len(t, secondResponse.Data.Items, 1)
	assert.Equal(t, "a***3", secondResponse.Data.Items[0].Alias)

	// Another authenticated inviter only sees their own invitees.
	otherRecorder := callAffHandler(GetAffInvitees, "/api/user/aff/invitees", inviterB.Id)
	var otherResponse struct {
		Data struct {
			Total int `json:"total"`
			Items []struct {
				Alias string `json:"alias"`
			} `json:"items"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(otherRecorder.Body.Bytes(), &otherResponse))
	assert.Equal(t, 1, otherResponse.Data.Total)
	require.Len(t, otherResponse.Data.Items, 1)
	assert.Equal(t, "d***e", otherResponse.Data.Items[0].Alias)
	assert.NotContains(t, otherRecorder.Body.String(), "a***3")
}

func TestGetAffBonusReturnsSummaryAndRecords(t *testing.T) {
	setupAffControllerTest(t)

	inviterA := createAffControllerUser(t, "inviter-a", 0, common.UserStatusEnabled, 210_000, 500_000)
	inviterB := createAffControllerUser(t, "inviter-b", 0, common.UserStatusEnabled, 0, 0)
	alice := createAffControllerUser(t, "alice123", inviterA.Id, common.UserStatusEnabled, 0, 0)
	createAffControllerUser(t, "bob", inviterA.Id, common.UserStatusDisabled, 0, 0)
	charlie := createAffControllerUser(t, "charlie", inviterA.Id, common.UserStatusEnabled, 0, 0)
	dave := createAffControllerUser(t, "dave", inviterB.Id, common.UserStatusEnabled, 0, 0)

	createAffControllerRebate(t, "BONUS-1", inviterA.Id, alice.Id, 5_000_000, 150_000, 3)
	createAffControllerRebate(t, "BONUS-2", inviterA.Id, alice.Id, 2_000_000, 60_000, 3)
	createAffControllerRebate(t, "BONUS-3", inviterA.Id, charlie.Id, 1_000_000, 0, 0)
	createAffControllerRebate(t, "BONUS-4", inviterB.Id, dave.Id, 9_000_000, 270_000, 3)

	recorder := callAffHandler(GetAffBonus, "/api/user/aff/bonus?p=1&page_size=10&inviter_id="+strconv.Itoa(inviterB.Id), inviterA.Id)
	require.Equal(t, http.StatusOK, recorder.Code)
	var response struct {
		Success bool   `json:"success"`
		Message string `json:"message"`
		Data    struct {
			Summary struct {
				InviteeCount      int64   `json:"invitee_count"`
				TotalTopupQuota   int64   `json:"total_topup_quota"`
				TotalTopupAmount  float64 `json:"total_topup_amount"`
				TotalRebateQuota  int64   `json:"total_rebate_quota"`
				TotalRebateAmount float64 `json:"total_rebate_amount"`
				PendingQuota      int     `json:"pending_quota"`
				HistoryQuota      int     `json:"history_quota"`
				RebatePercent     int     `json:"rebate_percent"`
				RebateEnabled     bool    `json:"rebate_enabled"`
				QuotaPerUnit      float64 `json:"quota_per_unit"`
			} `json:"summary"`
			Page     int `json:"page"`
			PageSize int `json:"page_size"`
			Total    int `json:"total"`
			Items    []struct {
				Id           int     `json:"id"`
				InviteeAlias string  `json:"invitee_alias"`
				BaseQuota    int     `json:"base_quota"`
				BaseAmount   float64 `json:"base_amount"`
				RebateQuota  int     `json:"rebate_quota"`
				RebateAmount float64 `json:"rebate_amount"`
				Percent      int     `json:"percent"`
				CreatedAt    int64   `json:"created_at"`
			} `json:"items"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	require.True(t, response.Success)
	assert.Equal(t, int64(3), response.Data.Summary.InviteeCount)
	assert.Equal(t, int64(8_000_000), response.Data.Summary.TotalTopupQuota)
	assert.Equal(t, 16.0, response.Data.Summary.TotalTopupAmount)
	assert.Equal(t, int64(210_000), response.Data.Summary.TotalRebateQuota)
	assert.Equal(t, 0.42, response.Data.Summary.TotalRebateAmount)
	assert.Equal(t, 210_000, response.Data.Summary.PendingQuota)
	assert.Equal(t, 500_000, response.Data.Summary.HistoryQuota)
	assert.Equal(t, 3, response.Data.Summary.RebatePercent)
	assert.True(t, response.Data.Summary.RebateEnabled)
	assert.Equal(t, 500000.0, response.Data.Summary.QuotaPerUnit)
	assert.Equal(t, 1, response.Data.Page)
	assert.Equal(t, 10, response.Data.PageSize)
	assert.Equal(t, 2, response.Data.Total)
	require.Len(t, response.Data.Items, 2)
	assert.Equal(t, "a***3", response.Data.Items[0].InviteeAlias)
	assert.Equal(t, 2_000_000, response.Data.Items[0].BaseQuota)
	assert.Equal(t, 4.0, response.Data.Items[0].BaseAmount)
	assert.Equal(t, 60_000, response.Data.Items[0].RebateQuota)
	assert.Equal(t, 0.12, response.Data.Items[0].RebateAmount)
	assert.Equal(t, 3, response.Data.Items[0].Percent)
	assert.Equal(t, int64(1710000000), response.Data.Items[0].CreatedAt)
	assert.Equal(t, 5_000_000, response.Data.Items[1].BaseQuota)
	assert.Equal(t, 150_000, response.Data.Items[1].RebateQuota)

	for _, secret := range []string{"alice123", "charlie", "dave", "@example.com", "d***e"} {
		assert.NotContains(t, recorder.Body.String(), secret)
	}

	secondPage := callAffHandler(GetAffBonus, "/api/user/aff/bonus?p=2&page_size=1", inviterA.Id)
	var secondResponse struct {
		Data struct {
			Total int `json:"total"`
			Items []struct {
				BaseQuota int `json:"base_quota"`
			} `json:"items"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(secondPage.Body.Bytes(), &secondResponse))
	assert.Equal(t, 2, secondResponse.Data.Total)
	require.Len(t, secondResponse.Data.Items, 1)
	assert.Equal(t, 5_000_000, secondResponse.Data.Items[0].BaseQuota)

	// The other inviter sees only their own bonus record.
	otherRecorder := callAffHandler(GetAffBonus, "/api/user/aff/bonus", inviterB.Id)
	var otherResponse struct {
		Data struct {
			Summary struct {
				InviteeCount     int64 `json:"invitee_count"`
				TotalRebateQuota int64 `json:"total_rebate_quota"`
			} `json:"summary"`
			Total int `json:"total"`
			Items []struct {
				InviteeAlias string `json:"invitee_alias"`
			} `json:"items"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(otherRecorder.Body.Bytes(), &otherResponse))
	assert.Equal(t, int64(1), otherResponse.Data.Summary.InviteeCount)
	assert.Equal(t, int64(270_000), otherResponse.Data.Summary.TotalRebateQuota)
	assert.Equal(t, 1, otherResponse.Data.Total)
	require.Len(t, otherResponse.Data.Items, 1)
	assert.Equal(t, "d***e", otherResponse.Data.Items[0].InviteeAlias)

	// Turning the rebate off is reflected in the summary without hiding
	// already-earned records.
	common.InviteRebatePercent = 0
	disabledRecorder := callAffHandler(GetAffBonus, "/api/user/aff/bonus", inviterA.Id)
	var disabledResponse struct {
		Data struct {
			Summary struct {
				TotalRebateQuota int64 `json:"total_rebate_quota"`
				RebatePercent    int   `json:"rebate_percent"`
				RebateEnabled    bool  `json:"rebate_enabled"`
			} `json:"summary"`
			Total int `json:"total"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(disabledRecorder.Body.Bytes(), &disabledResponse))
	assert.Equal(t, int64(210_000), disabledResponse.Data.Summary.TotalRebateQuota)
	assert.Equal(t, 0, disabledResponse.Data.Summary.RebatePercent)
	assert.False(t, disabledResponse.Data.Summary.RebateEnabled)
	assert.Equal(t, 2, disabledResponse.Data.Total)
}

func TestAffHandlersRejectUnauthenticatedRequests(t *testing.T) {
	for _, tc := range []struct {
		name    string
		handler gin.HandlerFunc
		path    string
	}{
		{name: "invitees", handler: GetAffInvitees, path: "/api/user/aff/invitees"},
		{name: "bonus", handler: GetAffBonus, path: "/api/user/aff/bonus"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			recorder := callAffHandler(tc.handler, tc.path, 0)
			assert.Equal(t, http.StatusUnauthorized, recorder.Code)
			var response struct {
				Success bool           `json:"success"`
				Message string         `json:"message"`
				Data    map[string]any `json:"data"`
			}
			require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
			assert.False(t, response.Success)
			assert.Equal(t, "Unauthorized, insufficient privileges", response.Message)
			assert.Empty(t, response.Data)
		})
	}
}
