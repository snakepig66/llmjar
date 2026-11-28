package controller

import (
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/operation_setting"

	"github.com/gin-gonic/gin"
	"github.com/shopspring/decimal"
	"github.com/smartwalle/alipay/v3"
)

type AlipayRequest struct {
	Amount        int64  `json:"amount"`
	PaymentMethod string `json:"payment_method"`
	Client        string `json:"client"`
}

const (
	alipayProductCodePagePay = "FAST_INSTANT_TRADE_PAY"
	alipayProductCodeWapPay  = "QUICK_WAP_WAY"
)

func getAlipayClient() (*alipay.Client, error) {
	if !isAlipayConfigured() {
		return nil, errors.New("alipay payment configuration is incomplete")
	}
	client, err := alipay.New(setting.AlipayAppId, setting.AlipayPrivateKey, !setting.AlipaySandbox)
	if err != nil {
		return nil, fmt.Errorf("failed to initialize alipay client: %w", err)
	}
	if err := client.LoadAliPayPublicKey(setting.AlipayPublicKey); err != nil {
		return nil, fmt.Errorf("failed to load alipay public key: %w", err)
	}
	return client, nil
}

func alipayMinTopUp() int64 {
	minTopup := int64(setting.AlipayMinTopUp)
	if operation_setting.GetQuotaDisplayType() == operation_setting.QuotaDisplayTypeTokens {
		quota, err := common.WalletQuotaFromDecimalStrict(
			decimal.NewFromInt(minTopup).Mul(decimal.NewFromFloat(common.QuotaPerUnit)),
		)
		if err != nil {
			return common.MaxWalletQuota
		}
		minTopup = int64(quota)
	}
	return minTopup
}

// RequestAlipay creates an Alipay web payment order and returns the cashier URL.
// Settlement is authoritative in AlipayNotify; GetAlipayTradeStatus only speeds
// up the returning browser's confirmation.
func RequestAlipay(c *gin.Context) {
	var req AlipayRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		paymentError(c, common.NewMessage("Invalid parameters"))
		return
	}
	if req.PaymentMethod != model.PaymentMethodAlipay || !isAlipayTopUpEnabled() {
		paymentError(c, common.NewMessage("Payment method does not exist"))
		return
	}
	minTopup := max(getMinTopup(), alipayMinTopUp())
	if req.Amount < minTopup {
		paymentError(c, common.NewMessage("Top-up amount cannot be less than {{min}}", map[string]any{"min": minTopup}))
		return
	}
	id := c.GetInt("id")
	if rejectInvalidTopUpQuota(c, id, req.Amount) {
		return
	}
	group, err := model.GetUserGroup(id, true)
	if err != nil {
		paymentError(c, common.NewMessage("Failed to get the user group"))
		return
	}
	payMoney := getPayMoney(req.Amount, group)
	if payMoney < 0.01 {
		paymentError(c, common.NewMessage("Payment amount is too low"))
		return
	}
	alipayClient, err := getAlipayClient()
	if err != nil {
		logger.LogError(c.Request.Context(), common.LogText("Alipay failed to initialize payment user_id=%d payment_method=%s amount=%d error=%q", id, req.PaymentMethod, req.Amount, err.Error()))
		paymentError(c, common.NewMessage("Payment information has not been configured by administrator"))
		return
	}

	tradeNo := fmt.Sprintf("ALIPAY-%d-%d-%s", id, time.Now().UnixMilli(), common.GetRandomString(6))
	amount := req.Amount
	if operation_setting.GetQuotaDisplayType() == operation_setting.QuotaDisplayTypeTokens {
		dAmount := decimal.NewFromInt(req.Amount)
		dQuotaPerUnit := decimal.NewFromFloat(common.QuotaPerUnit)
		amount = dAmount.Div(dQuotaPerUnit).IntPart()
	}
	topUp := &model.TopUp{
		UserId:          id,
		Amount:          amount,
		Money:           payMoney,
		TradeNo:         tradeNo,
		PaymentMethod:   model.PaymentMethodAlipay,
		PaymentProvider: model.PaymentProviderAlipay,
		CreateTime:      time.Now().Unix(),
		Status:          common.TopUpStatusPending,
	}
	if err := topUp.Insert(); err != nil {
		logger.LogError(c.Request.Context(), common.LogText("Alipay failed to create top-up order user_id=%d trade_no=%s amount=%d error=%q", id, tradeNo, req.Amount, err.Error()))
		paymentError(c, common.NewMessage("Failed to create order"))
		return
	}

	trade := alipay.Trade{
		NotifyURL:   service.GetCallbackAddress() + "/api/alipay/notify",
		ReturnURL:   paymentReturnPath("/console/wallet?topup=returning"),
		Subject:     fmt.Sprintf("LLM Jar 余额充值 ¥%d", req.Amount),
		OutTradeNo:  tradeNo,
		TotalAmount: strconv.FormatFloat(payMoney, 'f', 2, 64),
	}
	var payURL *url.URL
	if req.Client == "wap" {
		trade.ProductCode = alipayProductCodeWapPay
		payURL, err = alipayClient.TradeWapPay(alipay.TradeWapPay{Trade: trade})
	} else {
		trade.ProductCode = alipayProductCodePagePay
		payURL, err = alipayClient.TradePagePay(alipay.TradePagePay{Trade: trade})
	}
	if err != nil {
		logger.LogError(c.Request.Context(), common.LogText("Alipay failed to start payment user_id=%d trade_no=%s amount=%d money=%.2f client=%s error=%q", id, tradeNo, req.Amount, payMoney, req.Client, err.Error()))
		paymentError(c, common.NewMessage("Failed to start payment"))
		return
	}
	logger.LogInfo(c.Request.Context(), common.LogText("Alipay top-up order created user_id=%d trade_no=%s amount=%d money=%.2f client=%s", id, tradeNo, req.Amount, payMoney, req.Client))
	c.JSON(http.StatusOK, gin.H{"message": "success", "data": gin.H{
		"trade_no":     tradeNo,
		"pay_url":      payURL.String(),
		"total_amount": strconv.FormatFloat(payMoney, 'f', 2, 64),
	}})
}

// AlipayNotify receives Alipay asynchronous notifications. Alipay requires the
// exact plain-text success/fail acknowledgements.
func AlipayNotify(c *gin.Context) {
	if !isAlipayWebhookEnabled() {
		logger.LogWarn(c.Request.Context(), common.LogText("Alipay webhook rejected reason=webhook_disabled path=%q client_ip=%s", c.Request.RequestURI, c.ClientIP()))
		_, _ = c.Writer.Write([]byte("fail"))
		return
	}
	if err := c.Request.ParseForm(); err != nil {
		logger.LogError(c.Request.Context(), common.LogText("Alipay webhook failed to parse form path=%q client_ip=%s error=%q", c.Request.RequestURI, c.ClientIP(), err.Error()))
		_, _ = c.Writer.Write([]byte("fail"))
		return
	}
	alipayClient, err := getAlipayClient()
	if err != nil {
		logger.LogError(c.Request.Context(), common.LogText("Alipay webhook client is not initialized path=%q client_ip=%s error=%q", c.Request.RequestURI, c.ClientIP(), err.Error()))
		_, _ = c.Writer.Write([]byte("fail"))
		return
	}
	notification, err := alipayClient.DecodeNotification(c.Request.Context(), c.Request.Form)
	if err != nil {
		logger.LogWarn(c.Request.Context(), common.LogText("Alipay webhook signature verification failed path=%q client_ip=%s error=%q", c.Request.RequestURI, c.ClientIP(), err.Error()))
		_, _ = c.Writer.Write([]byte("fail"))
		return
	}
	logger.LogInfo(c.Request.Context(), common.LogText("Alipay webhook signature verified trade_no=%s out_trade_no=%s trade_status=%s client_ip=%s", notification.TradeNo, notification.OutTradeNo, notification.TradeStatus, c.ClientIP()))

	if notification.AppId != setting.AlipayAppId {
		logger.LogWarn(c.Request.Context(), common.LogText("Alipay webhook app_id mismatch out_trade_no=%s notify_app_id=%q configured_app_id=%q client_ip=%s", notification.OutTradeNo, notification.AppId, setting.AlipayAppId, c.ClientIP()))
		_, _ = c.Writer.Write([]byte("fail"))
		return
	}
	if notification.TradeStatus != alipay.TradeStatusSuccess && notification.TradeStatus != alipay.TradeStatusFinished {
		logger.LogInfo(c.Request.Context(), common.LogText("Alipay webhook ignored event out_trade_no=%s trade_status=%s client_ip=%s", notification.OutTradeNo, notification.TradeStatus, c.ClientIP()))
		_, _ = c.Writer.Write([]byte("success"))
		return
	}
	topUp := model.GetTopUpByTradeNo(notification.OutTradeNo)
	if topUp == nil {
		logger.LogWarn(c.Request.Context(), common.LogText("Alipay callback order not found out_trade_no=%s client_ip=%s", notification.OutTradeNo, c.ClientIP()))
		_, _ = c.Writer.Write([]byte("fail"))
		return
	}
	notifyAmount, parseErr := strconv.ParseFloat(notification.TotalAmount, 64)
	if parseErr != nil || math.Abs(notifyAmount-topUp.Money) > 0.01 {
		logger.LogWarn(c.Request.Context(), common.LogText("Alipay callback amount mismatch out_trade_no=%s notify_amount=%q order_money=%.2f client_ip=%s", notification.OutTradeNo, notification.TotalAmount, topUp.Money, c.ClientIP()))
		_, _ = c.Writer.Write([]byte("fail"))
		return
	}

	LockOrder(notification.OutTradeNo)
	defer UnlockOrder(notification.OutTradeNo)
	alreadyDone, err := model.RechargeAlipay(notification.OutTradeNo, c.ClientIP())
	if err != nil {
		switch {
		case errors.Is(err, model.ErrTopUpNotFound):
			logger.LogWarn(c.Request.Context(), common.LogText("Alipay callback order not found out_trade_no=%s client_ip=%s", notification.OutTradeNo, c.ClientIP()))
		case errors.Is(err, model.ErrPaymentMethodMismatch):
			logger.LogWarn(c.Request.Context(), common.LogText("Alipay order payment gateway mismatch out_trade_no=%s client_ip=%s", notification.OutTradeNo, c.ClientIP()))
		case errors.Is(err, model.ErrTopUpStatusInvalid):
			logger.LogWarn(c.Request.Context(), common.LogText("Alipay order status invalid out_trade_no=%s client_ip=%s", notification.OutTradeNo, c.ClientIP()))
		default:
			logger.LogError(c.Request.Context(), common.LogText("Alipay top-up processing failed out_trade_no=%s client_ip=%s error=%q", notification.OutTradeNo, c.ClientIP(), err.Error()))
		}
		_, _ = c.Writer.Write([]byte("fail"))
		return
	}
	if alreadyDone {
		logger.LogInfo(c.Request.Context(), common.LogText("Alipay duplicate callback ignored out_trade_no=%s client_ip=%s", notification.OutTradeNo, c.ClientIP()))
	} else {
		logger.LogInfo(c.Request.Context(), common.LogText("Alipay top-up succeeded out_trade_no=%s trade_no=%s client_ip=%s", notification.OutTradeNo, notification.TradeNo, c.ClientIP()))
	}
	_, _ = c.Writer.Write([]byte("success"))
}

// GetAlipayTradeStatus is polled by the returning browser. A successful remote
// query credits a still-pending local order immediately; the notify webhook is
// still the reliable fallback.
func GetAlipayTradeStatus(c *gin.Context) {
	tradeNo := c.Query("trade_no")
	if tradeNo == "" {
		paymentError(c, common.NewMessage("Invalid parameters"))
		return
	}
	userId := c.GetInt("id")
	topUp := model.GetTopUpByTradeNo(tradeNo)
	if topUp == nil || topUp.UserId != userId || topUp.PaymentProvider != model.PaymentProviderAlipay {
		paymentError(c, common.NewMessage("Top-up order does not exist"))
		return
	}
	if topUp.Status == common.TopUpStatusSuccess {
		c.JSON(http.StatusOK, gin.H{"message": "success", "data": gin.H{"status": "success"}})
		return
	}
	alipayClient, err := getAlipayClient()
	if err != nil {
		logger.LogError(c.Request.Context(), common.LogText("Alipay failed to initialize status query user_id=%d trade_no=%s error=%q", userId, tradeNo, err.Error()))
		paymentError(c, common.NewMessage("Payment information has not been configured by administrator"))
		return
	}
	queryRsp, err := alipayClient.TradeQuery(c.Request.Context(), alipay.TradeQuery{OutTradeNo: tradeNo})
	if err != nil || !queryRsp.IsSuccess() {
		if err != nil {
			logger.LogWarn(c.Request.Context(), common.LogText("Alipay trade query failed trade_no=%s error=%q", tradeNo, err.Error()))
		} else {
			logger.LogWarn(c.Request.Context(), common.LogText("Alipay trade query unsuccessful trade_no=%s code=%s sub_code=%s sub_msg=%q", tradeNo, queryRsp.Code, queryRsp.SubCode, queryRsp.SubMsg))
		}
		c.JSON(http.StatusOK, gin.H{"message": "success", "data": gin.H{"status": "pending"}})
		return
	}
	switch queryRsp.TradeStatus {
	case alipay.TradeStatusSuccess, alipay.TradeStatusFinished:
		LockOrder(tradeNo)
		defer UnlockOrder(tradeNo)
		alreadyDone, err := model.RechargeAlipay(tradeNo, c.ClientIP())
		if err != nil && !errors.Is(err, model.ErrTopUpStatusInvalid) {
			logger.LogError(c.Request.Context(), common.LogText("Alipay polling settlement failed trade_no=%s user_id=%d error=%q", tradeNo, userId, err.Error()))
			c.JSON(http.StatusOK, gin.H{"message": "success", "data": gin.H{"status": "pending"}})
			return
		}
		if err == nil && !alreadyDone {
			logger.LogInfo(c.Request.Context(), common.LogText("Alipay polling settlement succeeded trade_no=%s user_id=%d alipay_trade_no=%s", tradeNo, userId, queryRsp.TradeNo))
		}
		c.JSON(http.StatusOK, gin.H{"message": "success", "data": gin.H{"status": "success"}})
	case alipay.TradeStatusClosed:
		c.JSON(http.StatusOK, gin.H{"message": "success", "data": gin.H{"status": "closed"}})
	default:
		c.JSON(http.StatusOK, gin.H{"message": "success", "data": gin.H{"status": "pending"}})
	}
}
