package controller

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"

	"github.com/gin-gonic/gin"
)

var payloadLogDatePattern = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

type payloadLogSummary struct {
	common.PayloadLogEntry
	RequestBody  string `json:"-"`
	ResponseBody string `json:"-"`
}

func payloadLogMatches(entry *common.PayloadLogEntry, username, tokenName, modelName, query string) bool {
	contains := func(value, want string) bool {
		return want == "" || strings.Contains(strings.ToLower(value), strings.ToLower(want))
	}
	if !contains(entry.Username, username) || !contains(entry.TokenName, tokenName) || !contains(entry.Model, modelName) {
		return false
	}
	if query == "" {
		return true
	}
	q := strings.ToLower(query)
	return strings.Contains(strings.ToLower(entry.RequestId), q) ||
		strings.Contains(strings.ToLower(entry.RequestBody), q) ||
		strings.Contains(strings.ToLower(entry.ResponseBody), q)
}

func payloadLogFiles() ([]string, error) {
	files, err := filepath.Glob(filepath.Join(common.PayloadLogDir(), "*.jsonl"))
	if err != nil {
		return nil, err
	}
	sort.Sort(sort.Reverse(sort.StringSlice(files)))
	return files, nil
}

func ListPayloadLogs(c *gin.Context) {
	date := c.DefaultQuery("date", "")
	if !payloadLogDatePattern.MatchString(date) {
		common.ApiErrorT(c, "Invalid payload log date")
		return
	}
	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	pageSize, _ := strconv.Atoi(c.DefaultQuery("page_size", "50"))
	if page < 1 {
		page = 1
	}
	if pageSize < 1 || pageSize > 200 {
		pageSize = 50
	}
	username := c.Query("username")
	tokenName := c.Query("token_name")
	modelName := c.Query("model_name")
	query := c.Query("q")
	matches := make([]payloadLogSummary, 0, pageSize*4)
	path := common.PayloadLogPathForDate(date)
	err := common.ScanPayloadLogLines(path, func(line []byte) bool {
		var entry common.PayloadLogEntry
		if err := common.Unmarshal(line, &entry); err != nil {
			return true
		}
		if payloadLogMatches(&entry, username, tokenName, modelName, query) {
			matches = append(matches, payloadLogSummary{PayloadLogEntry: entry})
		}
		return true
	})
	if err != nil && !os.IsNotExist(err) {
		common.ApiError(c, err)
		return
	}
	for left, right := 0, len(matches)-1; left < right; left, right = left+1, right-1 {
		matches[left], matches[right] = matches[right], matches[left]
	}
	total := len(matches)
	start := (page - 1) * pageSize
	if start > total {
		start = total
	}
	end := min(start+pageSize, total)
	common.ApiSuccess(c, gin.H{"items": matches[start:end], "total": total, "page": page, "page_size": pageSize})
}

func GetPayloadLog(c *gin.Context) {
	requestId := strings.TrimSpace(c.Query("request_id"))
	if requestId == "" {
		common.ApiErrorT(c, "Request id is required")
		return
	}
	files, err := payloadLogFiles()
	if err != nil {
		common.ApiError(c, err)
		return
	}
	for _, path := range files {
		var found *common.PayloadLogEntry
		scanErr := common.ScanPayloadLogLines(path, func(line []byte) bool {
			var entry common.PayloadLogEntry
			if err := common.Unmarshal(line, &entry); err != nil {
				return true
			}
			if entry.RequestId == requestId {
				found = &entry
				return false
			}
			return true
		})
		if scanErr != nil {
			common.ApiError(c, scanErr)
			return
		}
		if found != nil {
			common.ApiSuccess(c, found)
			return
		}
	}
	common.ApiSuccess(c, nil)
}
