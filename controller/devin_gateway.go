package controller

import (
	"bytes"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
)

// devinGatewayPanelURL is the local Devin gateway panel this console page
// reads. It stays on loopback; DEVIN_GATEWAY_PANEL_URL moves it.
func devinGatewayPanelURL() string {
	base := strings.TrimSpace(os.Getenv("DEVIN_GATEWAY_PANEL_URL"))
	if base == "" {
		base = "http://127.0.0.1:8792"
	}
	return strings.TrimSuffix(base, "/")
}

// proxyDevinGateway forwards one console request to the local panel and wraps
// its JSON answer in the console envelope. The panel holds the upstream
// credentials, so the browser never talks to it directly.
func proxyDevinGateway(c *gin.Context, method string, path string, body []byte) {
	req, err := http.NewRequestWithContext(c.Request.Context(), method, devinGatewayPanelURL()+path, bytes.NewReader(body))
	if err != nil {
		common.ApiErrorMsg(c, "devin gateway unavailable")
		return
	}
	if len(body) > 0 {
		req.Header.Set("Content-Type", "application/json")
	}
	client := &http.Client{Timeout: 15 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		common.ApiErrorMsg(c, "devin gateway unavailable: "+err.Error())
		return
	}
	defer resp.Body.Close()
	payload, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		common.ApiErrorMsg(c, "devin gateway read failed")
		return
	}
	var data any
	if err := common.Unmarshal(payload, &data); err != nil {
		common.ApiErrorMsg(c, "devin gateway returned invalid JSON")
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": resp.StatusCode < 400, "message": "", "data": data})
}

func GetDevinGatewayStatus(c *gin.Context) {
	proxyDevinGateway(c, http.MethodGet, "/api/status", nil)
}

func SwitchDevinGatewayModel(c *gin.Context) {
	body, err := io.ReadAll(io.LimitReader(c.Request.Body, 4096))
	if err != nil || len(body) == 0 {
		common.ApiErrorMsg(c, "missing request body")
		return
	}
	proxyDevinGateway(c, http.MethodPost, "/api/switch", body)
}
