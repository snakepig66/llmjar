package controller

import (
	"bufio"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"

	"github.com/gin-gonic/gin"
)

type payloadLogView struct {
	Timestamp         int64  `json:"timestamp"`
	RequestID         string `json:"request_id"`
	Method            string `json:"method"`
	Path              string `json:"path"`
	Status            int    `json:"status"`
	UserID            int    `json:"user_id,omitempty"`
	Username          string `json:"username,omitempty"`
	TokenID           int    `json:"token_id,omitempty"`
	TokenName         string `json:"token_name,omitempty"`
	ChannelID         int    `json:"channel_id,omitempty"`
	ChannelName       string `json:"channel_name,omitempty"`
	Model             string `json:"model,omitempty"`
	RequestBody       string `json:"request_body"`
	ResponseBody      string `json:"response_body"`
	RequestTruncated  bool   `json:"request_truncated,omitempty"`
	ResponseTruncated bool   `json:"response_truncated,omitempty"`
}

func readPayloadLogLine(path string, requestID string) (*payloadLogView, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 64*1024), 256*1024)
	for scanner.Scan() {
		line := scanner.Text()
		if !strings.Contains(line, requestID) {
			continue
		}
		var record payloadLogView
		if err := common.UnmarshalJsonStr(line, &record); err == nil && record.RequestID == requestID {
			return &record, nil
		}
	}
	return nil, scanner.Err()
}

// GetPayloadLog returns the plaintext capture for one relay request. This is
// sensitive diagnostic data, so unlike ordinary usage logs it is admin-only.
func GetPayloadLog(c *gin.Context) {
	if !common.PayloadLogEnabled {
		common.ApiErrorT(c, "Plaintext request logging is disabled")
		return
	}
	requestID := strings.TrimSpace(c.Query("request_id"))
	if requestID == "" {
		common.ApiErrorT(c, "Missing request_id")
		return
	}
	var scanErr error
	for i := range 10 {
		day := time.Now().AddDate(0, 0, -i).Format("2006-01-02")
		record, err := readPayloadLogLine(filepath.Join(common.PayloadLogDir(), day+".jsonl"), requestID)
		if record != nil {
			common.ApiSuccess(c, record)
			return
		}
		if err != nil && !os.IsNotExist(err) {
			scanErr = err
		}
	}
	if scanErr != nil {
		common.ApiError(c, scanErr)
		return
	}
	common.ApiErrorT(c, "No plaintext log found for this request")
}
