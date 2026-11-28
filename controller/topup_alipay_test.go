package controller

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/smartwalle/nsign"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

type alipayNotifyTestFixture struct {
	privateKey *rsa.PrivateKey
	appId      string
}

func pemEncodeBlock(blockType string, bytes []byte) string {
	return string(pem.EncodeToMemory(&pem.Block{Type: blockType, Bytes: bytes}))
}

func setupAlipayNotifyTest(t *testing.T) alipayNotifyTestFixture {
	t.Helper()
	confirmPaymentComplianceForTest(t)

	privateKey, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	publicKeyBytes, err := x509.MarshalPKIXPublicKey(&privateKey.PublicKey)
	require.NoError(t, err)
	privateKeyPEM := pemEncodeBlock("RSA PRIVATE KEY", x509.MarshalPKCS1PrivateKey(privateKey))
	publicKeyPEM := pemEncodeBlock("PUBLIC KEY", publicKeyBytes)

	originalEnabled := setting.AlipayEnabled
	originalAppId := setting.AlipayAppId
	originalPrivateKey := setting.AlipayPrivateKey
	originalPublicKey := setting.AlipayPublicKey
	originalSandbox := setting.AlipaySandbox
	originalDB := model.DB
	originalLogDB := model.LOG_DB
	originalMainDatabaseType := common.MainDatabaseType()
	originalLogDatabaseType := common.LogDatabaseType()
	originalQuotaPerUnit := common.QuotaPerUnit
	originalRedisEnabled := common.RedisEnabled
	t.Cleanup(func() {
		setting.AlipayEnabled = originalEnabled
		setting.AlipayAppId = originalAppId
		setting.AlipayPrivateKey = originalPrivateKey
		setting.AlipayPublicKey = originalPublicKey
		setting.AlipaySandbox = originalSandbox
		model.DB = originalDB
		model.LOG_DB = originalLogDB
		common.SetDatabaseTypes(originalMainDatabaseType, originalLogDatabaseType)
		common.QuotaPerUnit = originalQuotaPerUnit
		common.RedisEnabled = originalRedisEnabled
	})

	setting.AlipayEnabled = true
	setting.AlipayAppId = "2021000000000000"
	setting.AlipayPrivateKey = privateKeyPEM
	setting.AlipayPublicKey = publicKeyPEM
	setting.AlipaySandbox = true
	common.QuotaPerUnit = 500000
	common.RedisEnabled = false

	dbType := common.DatabaseType(os.Getenv("MODEL_TEST_DB_TYPE"))
	dsn := os.Getenv("MODEL_TEST_DSN")
	var dialector gorm.Dialector
	switch dbType {
	case "", common.DatabaseTypeSQLite:
		dbType = common.DatabaseTypeSQLite
		dialector = sqlite.Open(":memory:")
	case common.DatabaseTypeMySQL:
		dialector = mysql.Open(dsn)
	case common.DatabaseTypePostgreSQL:
		dialector = postgres.Open(dsn)
	default:
		require.FailNow(t, "unsupported MODEL_TEST_DB_TYPE", dbType)
	}
	db, err := gorm.Open(dialector, &gorm.Config{})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	require.NoError(t, db.AutoMigrate(&model.User{}, &model.TopUp{}, &model.Log{}))
	for _, table := range []string{"logs", "top_ups", "users"} {
		require.NoError(t, db.Exec("DELETE FROM "+table).Error)
	}
	model.DB = db
	model.LOG_DB = db
	common.SetDatabaseTypes(dbType, dbType)

	return alipayNotifyTestFixture{privateKey: privateKey, appId: setting.AlipayAppId}
}

func createAlipayNotifyOrder(t *testing.T, tradeNo string, userId int) {
	t.Helper()
	user := &model.User{Id: userId, Username: "alipay_notify_user", Status: common.UserStatusEnabled}
	require.NoError(t, model.DB.Create(user).Error)
	topUp := &model.TopUp{
		UserId:          userId,
		Amount:          10,
		Money:           10.0,
		TradeNo:         tradeNo,
		PaymentMethod:   model.PaymentMethodAlipay,
		PaymentProvider: model.PaymentProviderAlipay,
		CreateTime:      time.Now().Unix(),
		Status:          common.TopUpStatusPending,
	}
	require.NoError(t, topUp.Insert())
}

func signAlipayNotifyForm(t *testing.T, privateKey *rsa.PrivateKey, form url.Values) {
	t.Helper()
	signer := nsign.New(nsign.WithMethod(nsign.NewRSAMethod(crypto.SHA256, privateKey, nil)))
	signature, err := signer.SignValues(form, nsign.WithIgnore("sign", "sign_type", "alipay_cert_sn"))
	require.NoError(t, err)
	form.Set("sign", base64.StdEncoding.EncodeToString(signature))
}

func newAlipayNotifyForm(appId string, tradeNo string, totalAmount string) url.Values {
	return url.Values{
		"app_id":       {appId},
		"auth_app_id":  {appId},
		"charset":      {"utf-8"},
		"gmt_payment":  {"2026-01-01 12:00:00"},
		"notify_id":    {"notify-id"},
		"notify_time":  {"2026-01-01 12:00:01"},
		"notify_type":  {"trade_status_sync"},
		"out_trade_no": {tradeNo},
		"sign_type":    {"RSA2"},
		"subject":      {"LLM Jar 余额充值 ¥10"},
		"total_amount": {totalAmount},
		"trade_no":     {"2026010100000001"},
		"trade_status": {"TRADE_SUCCESS"},
		"version":      {"1.0"},
	}
}

func postAlipayNotifyForm(t *testing.T, form url.Values) *httptest.ResponseRecorder {
	t.Helper()
	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	request := httptest.NewRequest(http.MethodPost, "/api/alipay/notify", strings.NewReader(form.Encode()))
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	context.Request = request
	AlipayNotify(context)
	return recorder
}

func userQuotaForAlipayNotifyTest(t *testing.T, userId int) int {
	t.Helper()
	var user model.User
	require.NoError(t, model.DB.Select("quota").Where("id = ?", userId).First(&user).Error)
	return user.Quota
}

func TestAlipayNotifyEndToEnd(t *testing.T) {
	t.Run("valid notification credits once and replay stays idempotent", func(t *testing.T) {
		fixture := setupAlipayNotifyTest(t)
		createAlipayNotifyOrder(t, "ALIPAY-NOTIFY-VALID", 701)
		form := newAlipayNotifyForm(fixture.appId, "ALIPAY-NOTIFY-VALID", "10.00")
		signAlipayNotifyForm(t, fixture.privateKey, form)

		recorder := postAlipayNotifyForm(t, form)
		assert.Equal(t, "success", recorder.Body.String())
		assert.Equal(t, 10*500000, userQuotaForAlipayNotifyTest(t, 701))
		topUp := model.GetTopUpByTradeNo("ALIPAY-NOTIFY-VALID")
		require.NotNil(t, topUp)
		assert.Equal(t, common.TopUpStatusSuccess, topUp.Status)

		recorder = postAlipayNotifyForm(t, form)
		assert.Equal(t, "success", recorder.Body.String())
		assert.Equal(t, 10*500000, userQuotaForAlipayNotifyTest(t, 701))
	})

	t.Run("amount mismatch is rejected without credit", func(t *testing.T) {
		fixture := setupAlipayNotifyTest(t)
		createAlipayNotifyOrder(t, "ALIPAY-NOTIFY-AMOUNT", 702)
		form := newAlipayNotifyForm(fixture.appId, "ALIPAY-NOTIFY-AMOUNT", "10.02")
		signAlipayNotifyForm(t, fixture.privateKey, form)

		recorder := postAlipayNotifyForm(t, form)
		assert.Equal(t, "fail", recorder.Body.String())
		assert.Equal(t, 0, userQuotaForAlipayNotifyTest(t, 702))
		assert.Equal(t, common.TopUpStatusPending, model.GetTopUpByTradeNo("ALIPAY-NOTIFY-AMOUNT").Status)
	})

	t.Run("foreign app id is rejected without credit", func(t *testing.T) {
		fixture := setupAlipayNotifyTest(t)
		createAlipayNotifyOrder(t, "ALIPAY-NOTIFY-APPID", 703)
		form := newAlipayNotifyForm("foreign-app-id", "ALIPAY-NOTIFY-APPID", "10.00")
		signAlipayNotifyForm(t, fixture.privateKey, form)

		recorder := postAlipayNotifyForm(t, form)
		assert.Equal(t, "fail", recorder.Body.String())
		assert.Equal(t, 0, userQuotaForAlipayNotifyTest(t, 703))
	})

	t.Run("bad signature is rejected", func(t *testing.T) {
		fixture := setupAlipayNotifyTest(t)
		createAlipayNotifyOrder(t, "ALIPAY-NOTIFY-BADSIG", 704)
		form := newAlipayNotifyForm(fixture.appId, "ALIPAY-NOTIFY-BADSIG", "10.00")
		signAlipayNotifyForm(t, fixture.privateKey, form)
		form.Set("total_amount", "10.01")

		recorder := postAlipayNotifyForm(t, form)
		assert.Equal(t, "fail", recorder.Body.String())
		assert.Equal(t, 0, userQuotaForAlipayNotifyTest(t, 704))
	})

	t.Run("unknown order is rejected", func(t *testing.T) {
		fixture := setupAlipayNotifyTest(t)
		form := newAlipayNotifyForm(fixture.appId, "ALIPAY-NOTIFY-MISSING", "10.00")
		signAlipayNotifyForm(t, fixture.privateKey, form)

		recorder := postAlipayNotifyForm(t, form)
		assert.Equal(t, "fail", recorder.Body.String())
	})

	t.Run("disabled webhook is rejected", func(t *testing.T) {
		fixture := setupAlipayNotifyTest(t)
		createAlipayNotifyOrder(t, "ALIPAY-NOTIFY-DISABLED", 705)
		setting.AlipayEnabled = false
		form := newAlipayNotifyForm(fixture.appId, "ALIPAY-NOTIFY-DISABLED", "10.00")
		signAlipayNotifyForm(t, fixture.privateKey, form)

		recorder := postAlipayNotifyForm(t, form)
		assert.Equal(t, "fail", recorder.Body.String())
		assert.Equal(t, 0, userQuotaForAlipayNotifyTest(t, 705))
	})
}

func TestAlipayNotifyIgnoresNonSuccessSignedStatus(t *testing.T) {
	fixture := setupAlipayNotifyTest(t)
	createAlipayNotifyOrder(t, "ALIPAY-NOTIFY-PENDING", 706)
	form := newAlipayNotifyForm(fixture.appId, "ALIPAY-NOTIFY-PENDING", "10.00")
	form.Set("trade_status", "WAIT_BUYER_PAY")
	signAlipayNotifyForm(t, fixture.privateKey, form)

	recorder := postAlipayNotifyForm(t, form)
	assert.Equal(t, "success", recorder.Body.String())
	assert.Equal(t, 0, userQuotaForAlipayNotifyTest(t, 706))
	assert.Equal(t, common.TopUpStatusPending, model.GetTopUpByTradeNo("ALIPAY-NOTIFY-PENDING").Status)
}

func TestAlipayAvailabilityRequiresCompliance(t *testing.T) {
	setupAlipayNotifyTest(t)
	paymentSetting := operation_setting.GetPaymentSetting()
	paymentSetting.ComplianceConfirmed = false
	assert.False(t, isAlipayWebhookEnabled())
}
