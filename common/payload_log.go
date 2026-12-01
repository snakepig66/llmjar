package common

import (
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

var PayloadLogEnabled bool

var (
	payloadCleanupMu  sync.Mutex
	payloadCleanupDay string
)

// CleanupPayloadLogs keeps the current day plus the two previous calendar
// days. Invalid or non-JSONL files are left untouched.
func CleanupPayloadLogs(now time.Time) error {
	dir := PayloadLogDir()
	cutoff := now.AddDate(0, 0, -2).Format("2006-01-02")
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || filepath.Ext(name) != ".jsonl" {
			continue
		}
		day := strings.TrimSuffix(name, ".jsonl")
		if _, err := time.ParseInLocation("2006-01-02", day, time.Local); err != nil {
			continue
		}
		if day >= cutoff {
			continue
		}
		if err := os.Remove(filepath.Join(dir, name)); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	return nil
}

func cleanupPayloadLogsOnce(now time.Time) {
	day := now.Format("2006-01-02")
	payloadCleanupMu.Lock()
	defer payloadCleanupMu.Unlock()
	if payloadCleanupDay == day {
		return
	}
	if err := CleanupPayloadLogs(now); err != nil {
		SysError(LogText("failed to clean payload logs: %s", err.Error()))
		return
	}
	payloadCleanupDay = day
}

func PayloadLogDir() string {
	dsn := SQLitePath
	if i := strings.Index(dsn, "?"); i >= 0 {
		dsn = dsn[:i]
	}
	if dsn == "" {
		dsn = "one-api.db"
	}
	return filepath.Join(filepath.Dir(dsn), "payload-logs")
}

func AppendPayloadLog(record any) error {
	now := time.Now()
	cleanupPayloadLogsOnce(now)
	dir := PayloadLogDir()
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	line, err := Marshal(record)
	if err != nil {
		return err
	}
	path := filepath.Join(dir, now.Format("2006-01-02")+".jsonl")
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = f.Write(append(line, '\n'))
	return err
}
