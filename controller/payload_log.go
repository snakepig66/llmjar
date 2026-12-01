package controller

import (
	"bufio"
	"os"
	"path/filepath"
	"strconv"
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

type payloadLogSummary struct {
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
	RequestTruncated  bool   `json:"request_truncated,omitempty"`
	ResponseTruncated bool   `json:"response_truncated,omitempty"`
}

func summarizePayloadLog(record payloadLogView) payloadLogSummary {
	return payloadLogSummary{
		Timestamp:         record.Timestamp,
		RequestID:         record.RequestID,
		Method:            record.Method,
		Path:              record.Path,
		Status:            record.Status,
		UserID:            record.UserID,
		Username:          record.Username,
		TokenID:           record.TokenID,
		TokenName:         record.TokenName,
		ChannelID:         record.ChannelID,
		ChannelName:       record.ChannelName,
		Model:             record.Model,
		RequestTruncated:  record.RequestTruncated,
		ResponseTruncated: record.ResponseTruncated,
	}
}

// ListPayloadLogs scans one daily JSONL file and returns metadata only; the
// plaintext bodies stay behind the single-request endpoint. The page scans a
// local admin diagnostic file, so it intentionally does not expose bodies in
// the list response or write them into the database.
func ListPayloadLogs(c *gin.Context) {
	if !common.PayloadLogEnabled {
		common.ApiErrorT(c, "Plaintext request logging is disabled")
		return
	}
	day := strings.TrimSpace(c.DefaultQuery("date", time.Now().Format("2006-01-02")))
	parsedDay, err := time.ParseInLocation("2006-01-02", day, time.Local)
	if err != nil || parsedDay.Format("2006-01-02") != day {
		common.ApiErrorT(c, "Invalid date")
		return
	}
	username := strings.ToLower(strings.TrimSpace(c.Query("username")))
	tokenName := strings.ToLower(strings.TrimSpace(c.Query("token_name")))
	modelName := strings.ToLower(strings.TrimSpace(c.Query("model_name")))
	fullText := strings.ToLower(strings.TrimSpace(c.Query("q")))

	path := filepath.Join(common.PayloadLogDir(), day+".jsonl")
	f, err := os.Open(path)
	if err != nil {
		if os.IsNotExist(err) {
			common.ApiSuccess(c, gin.H{"page": 1, "page_size": 0, "total": 0, "items": []payloadLogSummary{}})
			return
		}
		common.ApiError(c, err)
		return
	}
	defer f.Close()

	matches := make([]payloadLogSummary, 0, 128)
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 64*1024), 256*1024)
	for scanner.Scan() {
		line := scanner.Text()
		if fullText != "" && !strings.Contains(strings.ToLower(line), fullText) {
			continue
		}
		var record payloadLogView
		if err := common.UnmarshalJsonStr(line, &record); err != nil {
			continue
		}
		if username != "" && !strings.Contains(strings.ToLower(record.Username), username) {
			continue
		}
		if tokenName != "" && !strings.Contains(strings.ToLower(record.TokenName), tokenName) {
			continue
		}
		if modelName != "" && !strings.Contains(strings.ToLower(record.Model), modelName) {
			continue
		}
		matches = append(matches, summarizePayloadLog(record))
	}
	if err := scanner.Err(); err != nil {
		common.ApiError(c, err)
		return
	}
	for i, j := 0, len(matches)-1; i < j; i, j = i+1, j-1 {
		matches[i], matches[j] = matches[j], matches[i]
	}

	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	pageSize, _ := strconv.Atoi(c.DefaultQuery("page_size", "50"))
	if page < 1 {
		page = 1
	}
	if pageSize < 1 || pageSize > 100 {
		pageSize = 50
	}
	total := len(matches)
	start := (page - 1) * pageSize
	end := min(start+pageSize, total)
	items := []payloadLogSummary{}
	if start < total {
		items = matches[start:end]
	}
	common.ApiSuccess(c, gin.H{
		"page":      page,
		"page_size": pageSize,
		"total":     total,
		"items":     items,
	})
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
