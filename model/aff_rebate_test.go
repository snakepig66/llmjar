package model

import (
	"sync"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func resetAffRebateTestState(t *testing.T) {
	t.Helper()
	truncateTables(t)
	require.NoError(t, DB.AutoMigrate(&AffRebate{}))
	for _, table := range []string{"aff_rebates", "top_ups", "logs", "users"} {
		require.NoError(t, DB.Exec("DELETE FROM "+table).Error)
	}

	paymentSetting := operation_setting.GetPaymentSetting()
	oldPercent := common.InviteRebatePercent
	oldQuotaPerUnit := common.QuotaPerUnit
	oldRedis := common.RedisEnabled
	oldBatch := common.BatchUpdateEnabled
	oldLogConsume := common.LogConsumeEnabled
	oldConfirmed := paymentSetting.ComplianceConfirmed
	oldTermsVersion := paymentSetting.ComplianceTermsVersion
	t.Cleanup(func() {
		common.InviteRebatePercent = oldPercent
		common.QuotaPerUnit = oldQuotaPerUnit
		common.RedisEnabled = oldRedis
		common.BatchUpdateEnabled = oldBatch
		common.LogConsumeEnabled = oldLogConsume
		paymentSetting.ComplianceConfirmed = oldConfirmed
		paymentSetting.ComplianceTermsVersion = oldTermsVersion
		DB.Exec("DELETE FROM aff_rebates")
	})

	common.InviteRebatePercent = 3
	common.QuotaPerUnit = 500000
	common.RedisEnabled = false
	common.BatchUpdateEnabled = false
	common.LogConsumeEnabled = true
	paymentSetting.ComplianceConfirmed = true
	paymentSetting.ComplianceTermsVersion = operation_setting.CurrentComplianceTermsVersion
}

func createAffTestUser(t *testing.T, username string, inviterId int, status int) *User {
	t.Helper()
	user := &User{
		Username:        username,
		Password:        "unused-password-hash",
		Role:            common.RoleCommonUser,
		Status:          status,
		Group:           "default",
		AuthVersion:     1,
		AffCode:         username + "-aff",
		InviterId:       inviterId,
		CreatedAt:       1710000000,
		LastLoginAt:     0,
		AffHistoryQuota: 0,
	}
	require.NoError(t, DB.Create(user).Error)
	return user
}

func createAffTestTopUp(t *testing.T, tradeNo string, userId int, provider string, amount int64, money float64) *TopUp {
	t.Helper()
	topUp := &TopUp{
		UserId:          userId,
		Amount:          amount,
		Money:           money,
		TradeNo:         tradeNo,
		PaymentMethod:   provider,
		PaymentProvider: provider,
		Status:          common.TopUpStatusPending,
		CreateTime:      1710000000,
	}
	require.NoError(t, topUp.Insert())
	return topUp
}

func getAffTestUser(t *testing.T, id int) User {
	t.Helper()
	var user User
	require.NoError(t, DB.First(&user, id).Error)
	return user
}

func getAffTestRebates(t *testing.T) []AffRebate {
	t.Helper()
	var rebates []AffRebate
	require.NoError(t, DB.Order("id asc").Find(&rebates).Error)
	return rebates
}

func createAffTestRebate(t *testing.T, tradeNo string, inviterId int, inviteeId int, baseQuota int, rebateQuota int, percent int) {
	t.Helper()
	require.NoError(t, DB.Create(&AffRebate{
		TopUpId:     len(tradeNo) + rebateQuota,
		TradeNo:     tradeNo,
		InviterId:   inviterId,
		InviteeId:   inviteeId,
		BaseQuota:   baseQuota,
		RebateQuota: rebateQuota,
		Percent:     percent,
		CreatedAt:   1710000000,
	}).Error)
}

func TestInviteRebateCreditsOncePerTopUp(t *testing.T) {
	resetAffRebateTestState(t)

	inviter := createAffTestUser(t, "inviter-once", 0, common.UserStatusEnabled)
	require.NoError(t, DB.Model(&User{}).Where("id = ?", inviter.Id).Update("aff_count", 1).Error)
	invitee := createAffTestUser(t, "invitee-once", inviter.Id, common.UserStatusEnabled)
	order := createAffTestTopUp(t, "AFF-EPAY-ONCE", invitee.Id, PaymentProviderEpay, 10, 10)

	alreadyDone, err := RechargeEpay(order.TradeNo, "alipay", "127.0.0.1")
	require.NoError(t, err)
	assert.False(t, alreadyDone)

	assert.Equal(t, 5_000_000, getAffTestUser(t, invitee.Id).Quota)
	gotInviter := getAffTestUser(t, inviter.Id)
	assert.Equal(t, 150_000, gotInviter.AffQuota)
	assert.Equal(t, 150_000, gotInviter.AffHistoryQuota)
	assert.Equal(t, 1, gotInviter.AffCount, "a rebate must not change the invitee counter")

	rebates := getAffTestRebates(t)
	require.Len(t, rebates, 1)
	completed := GetTopUpByTradeNo(order.TradeNo)
	require.NotNil(t, completed)
	assert.Equal(t, common.TopUpStatusSuccess, completed.Status)
	assert.Equal(t, completed.Id, rebates[0].TopUpId)
	assert.Equal(t, order.TradeNo, rebates[0].TradeNo)
	assert.Equal(t, inviter.Id, rebates[0].InviterId)
	assert.Equal(t, invitee.Id, rebates[0].InviteeId)
	assert.Equal(t, 5_000_000, rebates[0].BaseQuota)
	assert.Equal(t, 150_000, rebates[0].RebateQuota)
	assert.Equal(t, 3, rebates[0].Percent)
	assert.Equal(t, completed.CompleteTime, rebates[0].CreatedAt)
	assert.True(t, DB.Migrator().HasIndex(&AffRebate{}, "idx_aff_rebates_trade_no"))
	var inviterLogs int64
	require.NoError(t, DB.Model(&Log{}).Where("user_id = ? AND type = ?", inviter.Id, LogTypeSystem).Count(&inviterLogs).Error)
	assert.GreaterOrEqual(t, inviterLogs, int64(1), "the inviter must receive an audit log entry for the rebate")

	// A duplicate callback is idempotent: no second credit and no second ledger row.
	alreadyDone, err = RechargeEpay(order.TradeNo, "alipay", "127.0.0.1")
	require.NoError(t, err)
	assert.True(t, alreadyDone)
	assert.Equal(t, 5_000_000, getAffTestUser(t, invitee.Id).Quota)
	gotInviter = getAffTestUser(t, inviter.Id)
	assert.Equal(t, 150_000, gotInviter.AffQuota)
	assert.Equal(t, 150_000, gotInviter.AffHistoryQuota)
	assert.Len(t, getAffTestRebates(t), 1)

	// The database unique constraint independently rejects a second rebate row
	// for the same order, even if an application-level guard were bypassed.
	duplicate := &AffRebate{
		TopUpId:     completed.Id,
		TradeNo:     order.TradeNo,
		InviterId:   inviter.Id,
		InviteeId:   invitee.Id,
		BaseQuota:   5_000_000,
		RebateQuota: 150_000,
		Percent:     3,
	}
	require.Error(t, DB.Create(duplicate).Error, "aff_rebates.trade_no must be unique")
	assert.Len(t, getAffTestRebates(t), 1)
}

func TestInviteRebateConcurrentCallbacksCreditOnce(t *testing.T) {
	resetAffRebateTestState(t)

	inviter := createAffTestUser(t, "inviter-race", 0, common.UserStatusEnabled)
	invitee := createAffTestUser(t, "invitee-race", inviter.Id, common.UserStatusEnabled)
	order := createAffTestTopUp(t, "AFF-EPAY-RACE", invitee.Id, PaymentProviderEpay, 10, 10)

	const callbacks = 4
	type result struct {
		alreadyDone bool
		err         error
	}
	results := make(chan result, callbacks)
	var wg sync.WaitGroup
	for range callbacks {
		wg.Go(func() {
			alreadyDone, err := RechargeEpay(order.TradeNo, "alipay", "127.0.0.1")
			results <- result{alreadyDone: alreadyDone, err: err}
		})
	}
	wg.Wait()
	close(results)

	completedFirst := 0
	for res := range results {
		require.NoError(t, res.err)
		if !res.alreadyDone {
			completedFirst++
		}
	}
	assert.Equal(t, 1, completedFirst, "exactly one concurrent callback may complete the order")
	assert.Equal(t, 5_000_000, getAffTestUser(t, invitee.Id).Quota)
	gotInviter := getAffTestUser(t, inviter.Id)
	assert.Equal(t, 150_000, gotInviter.AffQuota)
	assert.Equal(t, 150_000, gotInviter.AffHistoryQuota)
	assert.Len(t, getAffTestRebates(t), 1)
}

func TestInviteRebateUniqueTradeNoPreventsSecondCredit(t *testing.T) {
	resetAffRebateTestState(t)

	inviter := createAffTestUser(t, "inviter-unique", 0, common.UserStatusEnabled)
	invitee := createAffTestUser(t, "invitee-unique", inviter.Id, common.UserStatusEnabled)
	order := createAffTestTopUp(t, "AFF-EPAY-UNIQUE", invitee.Id, PaymentProviderEpay, 10, 10)
	// Simulate a ledger row that already exists for this order while the order
	// is still pending (e.g. a retried completion after an abnormal rollback).
	createAffTestRebate(t, order.TradeNo, inviter.Id, invitee.Id, 5_000_000, 150_000, 3)

	alreadyDone, err := RechargeEpay(order.TradeNo, "alipay", "127.0.0.1")
	require.NoError(t, err)
	assert.False(t, alreadyDone)

	assert.Equal(t, common.TopUpStatusSuccess, GetTopUpByTradeNo(order.TradeNo).Status)
	assert.Equal(t, 5_000_000, getAffTestUser(t, invitee.Id).Quota)
	gotInviter := getAffTestUser(t, inviter.Id)
	assert.Equal(t, 0, gotInviter.AffQuota, "the unique trade_no conflict must prevent a second aff_quota credit")
	assert.Equal(t, 0, gotInviter.AffHistoryQuota)
	assert.Len(t, getAffTestRebates(t), 1)
}

func TestInviteRebateAcrossAllTopUpCreditPaths(t *testing.T) {
	testCases := []struct {
		name      string
		provider  string
		amount    int64
		money     float64
		baseQuota int
		recharge  func(t *testing.T, order *TopUp)
		tradeNo   string
	}{
		{
			name: "epay callback", provider: PaymentProviderEpay, amount: 10, money: 10, baseQuota: 5_000_000, tradeNo: "AFF-PATH-EPAY",
			recharge: func(t *testing.T, order *TopUp) {
				alreadyDone, err := RechargeEpay(order.TradeNo, "alipay", "127.0.0.1")
				require.NoError(t, err)
				assert.False(t, alreadyDone)
			},
		},
		{
			name: "alipay callback", provider: PaymentProviderAlipay, amount: 10, money: 10, baseQuota: 5_000_000, tradeNo: "AFF-PATH-ALIPAY",
			recharge: func(t *testing.T, order *TopUp) {
				alreadyDone, err := RechargeAlipay(order.TradeNo, "127.0.0.1")
				require.NoError(t, err)
				assert.False(t, alreadyDone)
			},
		},
		{
			name: "stripe webhook", provider: PaymentProviderStripe, amount: 10, money: 10, baseQuota: 5_000_000, tradeNo: "AFF-PATH-STRIPE",
			recharge: func(t *testing.T, order *TopUp) {
				require.NoError(t, Recharge(order.TradeNo, "cus_test", "127.0.0.1"))
			},
		},
		{
			name: "creem webhook", provider: PaymentProviderCreem, amount: 5_000_000, money: 10, baseQuota: 5_000_000, tradeNo: "AFF-PATH-CREEM",
			recharge: func(t *testing.T, order *TopUp) {
				require.NoError(t, RechargeCreem(order.TradeNo, "", "", "127.0.0.1"))
			},
		},
		{
			name: "waffo webhook", provider: PaymentProviderWaffo, amount: 10, money: 10, baseQuota: 5_000_000, tradeNo: "AFF-PATH-WAFFO",
			recharge: func(t *testing.T, order *TopUp) {
				require.NoError(t, RechargeWaffo(order.TradeNo, "127.0.0.1"))
			},
		},
		{
			name: "waffo pancake webhook", provider: PaymentProviderWaffoPancake, amount: 10, money: 10, baseQuota: 5_000_000, tradeNo: "AFF-PATH-PANCAKE",
			recharge: func(t *testing.T, order *TopUp) {
				require.NoError(t, RechargeWaffoPancake(order.TradeNo))
			},
		},
		{
			name: "admin manual completion", provider: PaymentProviderEpay, amount: 10, money: 10, baseQuota: 5_000_000, tradeNo: "AFF-PATH-MANUAL",
			recharge: func(t *testing.T, order *TopUp) {
				require.NoError(t, ManualCompleteTopUp(order.TradeNo, "127.0.0.1"))
			},
		},
	}

	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			resetAffRebateTestState(t)
			inviter := createAffTestUser(t, "inviter-path", 0, common.UserStatusEnabled)
			invitee := createAffTestUser(t, "invitee-path", inviter.Id, common.UserStatusEnabled)
			order := createAffTestTopUp(t, tc.tradeNo, invitee.Id, tc.provider, tc.amount, tc.money)

			tc.recharge(t, order)

			assert.Equal(t, common.TopUpStatusSuccess, GetTopUpByTradeNo(tc.tradeNo).Status)
			assert.Equal(t, tc.baseQuota, getAffTestUser(t, invitee.Id).Quota)
			gotInviter := getAffTestUser(t, inviter.Id)
			wantRebate := tc.baseQuota * 3 / 100
			assert.Equal(t, wantRebate, gotInviter.AffQuota)
			assert.Equal(t, wantRebate, gotInviter.AffHistoryQuota)

			rebates := getAffTestRebates(t)
			require.Len(t, rebates, 1)
			assert.Equal(t, tc.tradeNo, rebates[0].TradeNo)
			assert.Equal(t, tc.baseQuota, rebates[0].BaseQuota)
			assert.Equal(t, wantRebate, rebates[0].RebateQuota)
			assert.Equal(t, 3, rebates[0].Percent)
		})
	}
}

func TestInviteRebateDisabledAndPercentBoundaries(t *testing.T) {
	testCases := []struct {
		name        string
		percent     int
		compliance  bool
		wantRebate  int
		wantPercent int
	}{
		{name: "zero disables rebate", percent: 0, compliance: true, wantRebate: 0, wantPercent: 0},
		{name: "unconfirmed compliance disables rebate", percent: 3, compliance: false, wantRebate: 0, wantPercent: 0},
		{name: "default three percent", percent: 3, compliance: true, wantRebate: 150_000, wantPercent: 3},
		{name: "hundred percent", percent: 100, compliance: true, wantRebate: 5_000_000, wantPercent: 100},
		{name: "out of range percent is not applied", percent: 101, compliance: true, wantRebate: 0, wantPercent: 0},
	}

	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			resetAffRebateTestState(t)
			common.InviteRebatePercent = tc.percent
			operation_setting.GetPaymentSetting().ComplianceConfirmed = tc.compliance

			inviter := createAffTestUser(t, "inviter-bound", 0, common.UserStatusEnabled)
			invitee := createAffTestUser(t, "invitee-bound", inviter.Id, common.UserStatusEnabled)
			order := createAffTestTopUp(t, "AFF-BOUNDARY", invitee.Id, PaymentProviderEpay, 10, 10)

			alreadyDone, err := RechargeEpay(order.TradeNo, "alipay", "127.0.0.1")
			require.NoError(t, err)
			assert.False(t, alreadyDone)

			assert.Equal(t, 5_000_000, getAffTestUser(t, invitee.Id).Quota, "the invitee is credited even when the rebate is disabled")
			gotInviter := getAffTestUser(t, inviter.Id)
			assert.Equal(t, tc.wantRebate, gotInviter.AffQuota)
			assert.Equal(t, tc.wantRebate, gotInviter.AffHistoryQuota)

			rebates := getAffTestRebates(t)
			require.Len(t, rebates, 1, "the order still records its base quota for invitee statistics")
			assert.Equal(t, 5_000_000, rebates[0].BaseQuota)
			assert.Equal(t, tc.wantRebate, rebates[0].RebateQuota)
			assert.Equal(t, tc.wantPercent, rebates[0].Percent)
		})
	}
}

func TestInviteRebateSkipsInvalidInviter(t *testing.T) {
	testCases := []struct {
		name    string
		prepare func(t *testing.T) (invitee *User, check func(t *testing.T))
	}{
		{
			name: "no inviter",
			prepare: func(t *testing.T) (*User, func(t *testing.T)) {
				invitee := createAffTestUser(t, "invitee-nolink", 0, common.UserStatusEnabled)
				return invitee, func(t *testing.T) {
					assert.Equal(t, 0, getAffTestUser(t, invitee.Id).AffQuota)
				}
			},
		},
		{
			name: "self invite",
			prepare: func(t *testing.T) (*User, func(t *testing.T)) {
				invitee := createAffTestUser(t, "invitee-self", 0, common.UserStatusEnabled)
				require.NoError(t, DB.Model(&User{}).Where("id = ?", invitee.Id).Update("inviter_id", invitee.Id).Error)
				return invitee, func(t *testing.T) {
					assert.Equal(t, 0, getAffTestUser(t, invitee.Id).AffQuota)
				}
			},
		},
		{
			name: "missing inviter",
			prepare: func(t *testing.T) (*User, func(t *testing.T)) {
				invitee := createAffTestUser(t, "invitee-missing", 999_999, common.UserStatusEnabled)
				return invitee, func(t *testing.T) {
					var count int64
					require.NoError(t, DB.Model(&User{}).Where("id = ?", 999_999).Count(&count).Error)
					assert.Zero(t, count)
				}
			},
		},
		{
			name: "deleted inviter",
			prepare: func(t *testing.T) (*User, func(t *testing.T)) {
				inviter := createAffTestUser(t, "inviter-deleted", 0, common.UserStatusEnabled)
				require.NoError(t, DB.Delete(&User{}, inviter.Id).Error)
				invitee := createAffTestUser(t, "invitee-deleted-inviter", inviter.Id, common.UserStatusEnabled)
				return invitee, func(t *testing.T) {
					var deleted User
					require.NoError(t, DB.Unscoped().First(&deleted, inviter.Id).Error)
					assert.Equal(t, 0, deleted.AffQuota)
				}
			},
		},
	}

	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			resetAffRebateTestState(t)
			invitee, check := tc.prepare(t)
			order := createAffTestTopUp(t, "AFF-INVALID-INVITER", invitee.Id, PaymentProviderEpay, 10, 10)

			alreadyDone, err := RechargeEpay(order.TradeNo, "alipay", "127.0.0.1")
			require.NoError(t, err, "an invalid inviter must never block the paid top-up")
			assert.False(t, alreadyDone)
			assert.Equal(t, 5_000_000, getAffTestUser(t, invitee.Id).Quota)
			assert.Empty(t, getAffTestRebates(t))
			check(t)
		})
	}
}

func TestInviteRebateNotAppliedToRedemptionCodes(t *testing.T) {
	resetAffRebateTestState(t)
	require.NoError(t, DB.AutoMigrate(&Redemption{}))
	require.NoError(t, DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(&Redemption{}).Error)
	t.Cleanup(func() {
		DB.Exec("DELETE FROM redemptions")
	})

	inviter := createAffTestUser(t, "inviter-redeem", 0, common.UserStatusEnabled)
	invitee := createAffTestUser(t, "invitee-redeem", inviter.Id, common.UserStatusEnabled)
	key := "20000000000000000000000000000001"
	require.NoError(t, DB.Create(&Redemption{
		Name:        "aff-redeem-test",
		Key:         key,
		Status:      common.RedemptionCodeStatusEnabled,
		Quota:       500_000,
		CreatedTime: common.GetTimestamp(),
	}).Error)

	quota, err := Redeem(key, invitee.Id)
	require.NoError(t, err)
	assert.Equal(t, 500_000, quota)

	gotInvitee := getAffTestUser(t, invitee.Id)
	assert.Equal(t, 500_000, gotInvitee.Quota)
	assert.Equal(t, 500_000, gotInvitee.GiftQuota, "redemption codes remain gift quota")
	assert.Equal(t, 0, getAffTestUser(t, inviter.Id).AffQuota, "redemption codes must not generate an invitation rebate")
	assert.Equal(t, 0, getAffTestUser(t, inviter.Id).AffHistoryQuota)
	assert.Empty(t, getAffTestRebates(t))
}

func TestAffInviteeAndBonusQueries(t *testing.T) {
	resetAffRebateTestState(t)

	inviterA := createAffTestUser(t, "inviter-a", 0, common.UserStatusEnabled)
	inviterB := createAffTestUser(t, "inviter-b", 0, common.UserStatusEnabled)
	require.NoError(t, DB.Model(&User{}).Where("id = ?", inviterA.Id).Updates(map[string]any{
		"aff_count":   3,
		"aff_quota":   210_000,
		"aff_history": 500_000,
	}).Error)

	alice := createAffTestUser(t, "alice123", inviterA.Id, common.UserStatusEnabled)
	createAffTestUser(t, "bob", inviterA.Id, common.UserStatusDisabled)
	charlie := createAffTestUser(t, "charlie", inviterA.Id, common.UserStatusEnabled)
	dave := createAffTestUser(t, "dave", inviterB.Id, common.UserStatusEnabled)

	createAffTestRebate(t, "QUERY-1", inviterA.Id, alice.Id, 5_000_000, 150_000, 3)
	createAffTestRebate(t, "QUERY-2", inviterA.Id, alice.Id, 2_000_000, 60_000, 3)
	createAffTestRebate(t, "QUERY-3", inviterA.Id, charlie.Id, 1_000_000, 0, 0)
	createAffTestRebate(t, "QUERY-4", inviterB.Id, dave.Id, 9_000_000, 270_000, 3)

	invitees, total, err := GetAffInvitees(inviterA.Id, &common.PageInfo{Page: 1, PageSize: 10})
	require.NoError(t, err)
	assert.Equal(t, int64(3), total)
	require.Len(t, invitees, 3)
	// Newest invitee first.
	assert.Equal(t, "c***e", invitees[0].Alias)
	assert.Equal(t, int64(1710000000), invitees[0].RegisteredAt)
	assert.Equal(t, "enabled", invitees[0].Status)
	assert.Equal(t, "topped_up", invitees[0].TopupStatus)
	assert.Equal(t, int64(1), invitees[0].TopupCount)
	assert.Equal(t, int64(1_000_000), invitees[0].TotalTopupQuota)
	assert.Equal(t, 2.0, invitees[0].TotalTopupAmount)

	assert.Equal(t, "b***b", invitees[1].Alias)
	assert.Equal(t, "disabled", invitees[1].Status)
	assert.Equal(t, "no_topup", invitees[1].TopupStatus)
	assert.Equal(t, int64(0), invitees[1].TopupCount)
	assert.Equal(t, int64(0), invitees[1].TotalTopupQuota)
	assert.Equal(t, 0.0, invitees[1].TotalTopupAmount)

	assert.Equal(t, "a***3", invitees[2].Alias)
	assert.Equal(t, "topped_up", invitees[2].TopupStatus)
	assert.Equal(t, int64(2), invitees[2].TopupCount)
	assert.Equal(t, int64(7_000_000), invitees[2].TotalTopupQuota)
	assert.Equal(t, 14.0, invitees[2].TotalTopupAmount)

	serialized, err := common.Marshal(invitees)
	require.NoError(t, err)
	for _, secret := range []string{"alice123", "bob", "charlie", "dave", "@"} {
		assert.NotContains(t, string(serialized), `"`+secret+`"`)
	}

	secondPage, total, err := GetAffInvitees(inviterA.Id, &common.PageInfo{Page: 2, PageSize: 2})
	require.NoError(t, err)
	assert.Equal(t, int64(3), total)
	require.Len(t, secondPage, 1)
	assert.Equal(t, "a***3", secondPage[0].Alias)

	summary, err := GetAffRebateSummary(inviterA.Id)
	require.NoError(t, err)
	assert.Equal(t, int64(3), summary.InviteeCount)
	assert.Equal(t, int64(8_000_000), summary.TotalTopupQuota, "zero-rebate top-ups still count toward invitee cumulative top-ups")
	assert.Equal(t, 16.0, summary.TotalTopupAmount)
	assert.Equal(t, int64(210_000), summary.TotalRebateQuota)
	assert.Equal(t, 0.42, summary.TotalRebateAmount)
	assert.Equal(t, 210_000, summary.PendingQuota)
	assert.Equal(t, 500_000, summary.HistoryQuota)
	assert.Equal(t, 3, summary.RebatePercent)
	assert.True(t, summary.RebateEnabled)
	assert.Equal(t, 500000.0, summary.QuotaPerUnit)

	records, total, err := GetAffRebateRecords(inviterA.Id, &common.PageInfo{Page: 1, PageSize: 10})
	require.NoError(t, err)
	assert.Equal(t, int64(2), total, "zero-rebate ledger rows and other inviters' rebates are excluded")
	require.Len(t, records, 2)
	assert.Equal(t, "a***3", records[0].InviteeAlias)
	assert.Equal(t, 2_000_000, records[0].BaseQuota)
	assert.Equal(t, 4.0, records[0].BaseAmount)
	assert.Equal(t, 60_000, records[0].RebateQuota)
	assert.Equal(t, 0.12, records[0].RebateAmount)
	assert.Equal(t, 3, records[0].Percent)
	assert.Equal(t, 5_000_000, records[1].BaseQuota)
	assert.Equal(t, 150_000, records[1].RebateQuota)

	oneRecord, total, err := GetAffRebateRecords(inviterA.Id, &common.PageInfo{Page: 2, PageSize: 1})
	require.NoError(t, err)
	assert.Equal(t, int64(2), total)
	require.Len(t, oneRecord, 1)
	assert.Equal(t, 5_000_000, oneRecord[0].BaseQuota)

	// Disabling the rebate does not hide already-earned records.
	common.InviteRebatePercent = 0
	summary, err = GetAffRebateSummary(inviterA.Id)
	require.NoError(t, err)
	assert.Equal(t, 0, summary.RebatePercent)
	assert.False(t, summary.RebateEnabled)
	assert.Equal(t, int64(210_000), summary.TotalRebateQuota)
	records, total, err = GetAffRebateRecords(inviterA.Id, &common.PageInfo{Page: 1, PageSize: 10})
	require.NoError(t, err)
	assert.Equal(t, int64(2), total)
	assert.Len(t, records, 2)

	// A soft-deleted invitee disappears from the active invitee list, while
	// historical records still show the masked alias.
	require.NoError(t, DB.Delete(&User{}, alice.Id).Error)
	invitees, total, err = GetAffInvitees(inviterA.Id, &common.PageInfo{Page: 1, PageSize: 10})
	require.NoError(t, err)
	assert.Equal(t, int64(2), total)
	assert.Len(t, invitees, 2)
	records, total, err = GetAffRebateRecords(inviterA.Id, &common.PageInfo{Page: 1, PageSize: 10})
	require.NoError(t, err)
	assert.Equal(t, int64(2), total)
	assert.Equal(t, "a***3", records[0].InviteeAlias)

	for _, invalidId := range []int{0, -1} {
		_, _, err := GetAffInvitees(invalidId, &common.PageInfo{Page: 1, PageSize: 10})
		assert.Error(t, err)
		_, err = GetAffRebateSummary(invalidId)
		assert.Error(t, err)
		_, _, err = GetAffRebateRecords(invalidId, &common.PageInfo{Page: 1, PageSize: 10})
		assert.Error(t, err)
	}
}

func TestInviteRebatePercentOption(t *testing.T) {
	assert.Equal(t, 3, common.InviteRebatePercent, "InviteRebatePercent defaults to 3")
	resetAffRebateTestState(t)
	require.NoError(t, DB.AutoMigrate(&Option{}))
	require.NoError(t, DB.Exec("DELETE FROM options").Error)

	common.OptionMapRWMutex.Lock()
	previousMap := common.OptionMap
	if common.OptionMap == nil {
		common.OptionMap = make(map[string]string)
	}
	previousValue, hadPrevious := common.OptionMap["InviteRebatePercent"]
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		common.OptionMapRWMutex.Lock()
		if previousMap == nil {
			common.OptionMap = nil
		} else if hadPrevious {
			common.OptionMap["InviteRebatePercent"] = previousValue
		} else {
			delete(common.OptionMap, "InviteRebatePercent")
		}
		common.OptionMapRWMutex.Unlock()
		DB.Exec("DELETE FROM options")
	})

	require.NoError(t, UpdateOption("InviteRebatePercent", "5"))
	assert.Equal(t, 5, common.InviteRebatePercent)
	assert.Equal(t, "5", common.OptionMap["InviteRebatePercent"])
	var stored Option
	require.NoError(t, DB.Where(map[string]any{"key": "InviteRebatePercent"}).First(&stored).Error)
	assert.Equal(t, "5", stored.Value)

	for _, invalid := range []string{"-1", "101", "3.5", "abc"} {
		assert.Error(t, UpdateOption("InviteRebatePercent", invalid), "invalid value %q must be rejected", invalid)
		assert.Equal(t, 5, common.InviteRebatePercent)
	}

	require.NoError(t, UpdateOption("InviteRebatePercent", "0"))
	assert.Equal(t, 0, common.InviteRebatePercent)
	require.NoError(t, DB.Where(map[string]any{"key": "InviteRebatePercent"}).First(&stored).Error)
	assert.Equal(t, "0", stored.Value)

	// A malformed value already stored in the database is normalized to disabled.
	require.NoError(t, updateOptionMap("InviteRebatePercent", "999"))
	assert.Equal(t, 0, common.InviteRebatePercent)
	assert.Equal(t, "0", common.OptionMap["InviteRebatePercent"])
}

func TestAffRebateMigrationIdempotent(t *testing.T) {
	resetAffRebateTestState(t)

	// The shared test database already contains the pre-feature schema; adding
	// the new table models the upgrade path. Running AutoMigrate twice must be
	// idempotent and preserve data and the unique trade_no index.
	require.NoError(t, DB.Migrator().DropTable(&AffRebate{}))
	require.NoError(t, DB.AutoMigrate(&AffRebate{}))
	t.Cleanup(func() { DB.Exec("DELETE FROM aff_rebates") })

	first := AffRebate{
		TopUpId:     1,
		TradeNo:     "MIGRATE-AFF-1",
		InviterId:   1,
		InviteeId:   2,
		BaseQuota:   5_000_000,
		RebateQuota: 150_000,
		Percent:     3,
		CreatedAt:   1710000000,
	}
	require.NoError(t, DB.Create(&first).Error)

	require.NoError(t, DB.AutoMigrate(&AffRebate{}))
	assert.True(t, DB.Migrator().HasIndex(&AffRebate{}, "idx_aff_rebates_trade_no"))
	var count int64
	require.NoError(t, DB.Model(&AffRebate{}).Count(&count).Error)
	assert.Equal(t, int64(1), count)

	duplicate := first
	duplicate.Id = 0
	require.Error(t, DB.Create(&duplicate).Error)
	require.NoError(t, DB.Model(&AffRebate{}).Count(&count).Error)
	assert.Equal(t, int64(1), count)
}
