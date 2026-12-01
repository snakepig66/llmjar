package common

import (
	"bufio"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// PayloadLogEntry is the administrator-only plaintext relay diagnostic record.
type PayloadLogEntry struct {
	Timestamp         int64  `json:"timestamp"`
	RequestId         string `json:"request_id"`
	Method            string `json:"method"`
	Path              string `json:"path"`
	Status            int    `json:"status"`
	UserId            int    `json:"user_id"`
	Username          string `json:"username"`
	TokenId           int    `json:"token_id"`
	TokenName         string `json:"token_name"`
	ChannelId         int    `json:"channel_id"`
	ChannelName       string `json:"channel_name"`
	Model             string `json:"model"`
	RequestBody       string `json:"request_body"`
	RequestTruncated  bool   `json:"request_truncated,omitempty"`
	ResponseBody      string `json:"response_body"`
	ResponseTruncated bool   `json:"response_truncated,omitempty"`
}

var payloadLogWriteMu sync.Mutex

func PayloadLogEnabled() bool {
	return GetEnvOrDefaultBool("PAYLOAD_LOG_ENABLED", true)
}

func PayloadLogDir() string {
	if dir := strings.TrimSpace(os.Getenv("PAYLOAD_LOG_DIR")); dir != "" {
		return dir
	}
	if SQLitePath != "" {
		return filepath.Join(filepath.Dir(SQLitePath), "payload-logs")
	}
	return "payload-logs"
}

func PayloadLogPathForDate(date string) string {
	return filepath.Join(PayloadLogDir(), date+".jsonl")
}

func AppendPayloadLog(entry *PayloadLogEntry) error {
	if entry == nil || !PayloadLogEnabled() {
		return nil
	}
	if entry.Timestamp == 0 {
		entry.Timestamp = GetTimestamp()
	}
	line, err := Marshal(entry)
	if err != nil {
		return err
	}
	dir := PayloadLogDir()
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	date := time.Unix(entry.Timestamp, 0).Format("2006-01-02")
	path := PayloadLogPathForDate(date)
	payloadLogWriteMu.Lock()
	defer payloadLogWriteMu.Unlock()
	file, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer file.Close()
	_, err = file.Write(append(line, '\n'))
	return err
}

// ScanPayloadLogLines calls fn for every line in one JSONL payload-log file.
// The callback may return false to stop scanning early.
func ScanPayloadLogLines(path string, fn func(line []byte) bool) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 64*1024), 8*1024*1024)
	for scanner.Scan() {
		line := append([]byte(nil), scanner.Bytes()...)
		if !fn(line) {
			return nil
		}
	}
	return scanner.Err()
}
