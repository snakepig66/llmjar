package common

import (
	"bufio"
	"os"
	"path/filepath"
	"slices"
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

var (
	payloadLogWriteMu   sync.Mutex
	payloadLogCleanupMu sync.Mutex
	payloadLogLastClean time.Time
)

func PayloadLogEnabled() bool {
	return GetEnvOrDefaultBool("PAYLOAD_LOG_ENABLED", false)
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
	if err == nil {
		maybeCleanupPayloadLogs()
	}
	return err
}

func maybeCleanupPayloadLogs() {
	payloadLogCleanupMu.Lock()
	defer payloadLogCleanupMu.Unlock()
	if time.Since(payloadLogLastClean) < time.Hour {
		return
	}
	payloadLogLastClean = time.Now()
	if err := CleanupPayloadLogs(); err != nil {
		SysError(LogText("failed to clean payload logs: %s", err.Error()))
	}
}

// CleanupPayloadLogs removes old plaintext diagnostic files. Retention is
// deliberately short because these files can contain full prompts and responses.
func CleanupPayloadLogs() error {
	dir := PayloadLogDir()
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	retentionHours := GetEnvOrDefault("PAYLOAD_LOG_RETENTION_HOURS", 48)
	cutoff := time.Now().Add(-time.Duration(retentionHours) * time.Hour)
	type payloadFile struct {
		name string
		date time.Time
		size int64
	}
	files := make([]payloadFile, 0, len(entries))
	var total int64
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".jsonl") {
			continue
		}
		date, err := time.ParseInLocation("2006-01-02", strings.TrimSuffix(name, ".jsonl"), time.Local)
		if err != nil {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		total += info.Size()
		files = append(files, payloadFile{name: name, date: date, size: info.Size()})
	}
	slices.SortFunc(files, func(a, b payloadFile) int { return a.date.Compare(b.date) })
	maxTotal := int64(GetEnvOrDefault("PAYLOAD_LOG_MAX_TOTAL_MB", 1024)) * 1024 * 1024
	today := time.Now().Format("2006-01-02") + ".jsonl"
	for _, file := range files {
		expired := retentionHours > 0 && file.date.Add(24*time.Hour).Before(cutoff)
		overCap := maxTotal > 0 && total > maxTotal && file.name != today
		if !expired && !overCap {
			continue
		}
		if err := os.Remove(filepath.Join(dir, file.name)); err != nil && !os.IsNotExist(err) {
			return err
		}
		total -= file.size
	}
	return nil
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
