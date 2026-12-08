package common

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

var PayloadLogEnabled bool

var (
	payloadCleanupMu  sync.Mutex
	payloadCleanupDay string

	// payloadDayCapMu guards the once-per-day "day cap reached" notice so a
	// capped file does not log an error on every relayed request.
	payloadDayCapMu   sync.Mutex
	payloadDayCapDay  string
	payloadDropped    int64
	payloadDropNotice bool
)

// payloadLogMaxDayBytes is the hard per-file cap. A day's file never grows past
// this, whatever the directory total allows: the total cap deliberately keeps
// today's file, so without a per-file limit a busy day can fill the disk on its
// own. 0 disables the cap.
func payloadLogMaxDayBytes() int64 {
	return int64(GetEnvOrDefault("PAYLOAD_LOG_MAX_DAY_MB", 256)) * 1024 * 1024
}

// CleanupPayloadLogs keeps the current day plus the two previous calendar
// days, and drops the oldest days once the directory exceeds
// PAYLOAD_LOG_MAX_TOTAL_MB (0 disables the size cap). Invalid or non-JSONL
// files are left untouched, and today's file is never removed by the cap.
func CleanupPayloadLogs(now time.Time) error {
	dir := PayloadLogDir()
	cutoff := now.AddDate(0, 0, -2).Format("2006-01-02")
	today := now.Format("2006-01-02")
	maxTotal := int64(GetEnvOrDefault("PAYLOAD_LOG_MAX_TOTAL_MB", 1024)) * 1024 * 1024
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	type payloadLogFile struct {
		day  time.Time
		name string
		size int64
	}
	var files []payloadLogFile
	var total int64
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || filepath.Ext(name) != ".jsonl" {
			continue
		}
		day, err := time.ParseInLocation("2006-01-02", strings.TrimSuffix(name, ".jsonl"), time.Local)
		if err != nil {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		files = append(files, payloadLogFile{day: day, name: name, size: info.Size()})
		total += info.Size()
	}
	// Oldest first, so the cap drops the least recent days before the newer ones.
	slices.SortFunc(files, func(a, b payloadLogFile) int { return a.day.Compare(b.day) })
	for _, file := range files {
		expired := file.day.Format("2006-01-02") < cutoff
		overCap := maxTotal > 0 && total > maxTotal && file.day.Format("2006-01-02") != today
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
	if maxDay := payloadLogMaxDayBytes(); maxDay > 0 {
		if !payloadLogDayHasRoom(path, maxDay) {
			notePayloadLogDayCapped(now)
			return nil
		}
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = f.Write(append(line, '\n'))
	return err
}

// payloadLogDayHasRoom reports whether today's file can take another record.
// The file is opened per write, so a stat here is cheap and cannot race with a
// long-lived handle.
func payloadLogDayHasRoom(path string, maxDay int64) bool {
	info, err := os.Stat(path)
	if err != nil {
		return os.IsNotExist(err)
	}
	return info.Size() < maxDay
}

// notePayloadLogDayCapped logs once per calendar day when the per-file cap is
// hit, then stays quiet: the record is dropped, the relay is unaffected.
func notePayloadLogDayCapped(now time.Time) {
	day := now.Format("2006-01-02")
	payloadDayCapMu.Lock()
	defer payloadDayCapMu.Unlock()
	payloadDropped++
	if payloadDayCapDay == day && payloadDropNotice {
		return
	}
	payloadDayCapDay = day
	payloadDropNotice = true
	SysLog(LogText("payload log for %s reached PAYLOAD_LOG_MAX_DAY_MB, dropping further payload records", day))
}
