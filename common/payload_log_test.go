package common

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestCleanupPayloadLogsKeepsThreeCalendarDays(t *testing.T) {
	dir := t.TempDir()
	oldSQLitePath := SQLitePath
	SQLitePath = filepath.Join(dir, "one-api.db")
	t.Cleanup(func() { SQLitePath = oldSQLitePath })

	logDir := PayloadLogDir()
	if err := os.MkdirAll(logDir, 0700); err != nil {
		t.Fatal(err)
	}
	names := []string{"2026-11-27.jsonl", "2026-11-28.jsonl", "2026-11-29.jsonl", "2026-11-30.jsonl", "2026-12-01.jsonl", "notes.txt"}
	for _, name := range names {
		if err := os.WriteFile(filepath.Join(logDir, name), []byte("{}\n"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.Local)
	if err := CleanupPayloadLogs(now); err != nil {
		t.Fatal(err)
	}
	for _, deleted := range []string{"2026-11-27.jsonl", "2026-11-28.jsonl"} {
		if _, err := os.Stat(filepath.Join(logDir, deleted)); !os.IsNotExist(err) {
			t.Fatalf("%s should be deleted, stat err=%v", deleted, err)
		}
	}
	for _, kept := range []string{"2026-11-29.jsonl", "2026-11-30.jsonl", "2026-12-01.jsonl", "notes.txt"} {
		if _, err := os.Stat(filepath.Join(logDir, kept)); err != nil {
			t.Fatalf("%s should be kept: %v", kept, err)
		}
	}
}

func TestCleanupPayloadLogsDropsOldestDaysOverSizeCap(t *testing.T) {
	dir := t.TempDir()
	oldSQLitePath := SQLitePath
	SQLitePath = filepath.Join(dir, "one-api.db")
	t.Cleanup(func() { SQLitePath = oldSQLitePath })
	t.Setenv("PAYLOAD_LOG_MAX_TOTAL_MB", "1")

	logDir := PayloadLogDir()
	if err := os.MkdirAll(logDir, 0700); err != nil {
		t.Fatal(err)
	}
	// 600KB each: with a 1MB cap only today's file can stay, and the two
	// older days are dropped oldest first until the total fits.
	body := make([]byte, 600*1024)
	for _, name := range []string{"2026-11-30.jsonl", "2026-12-01.jsonl", "2026-12-02.jsonl"} {
		if err := os.WriteFile(filepath.Join(logDir, name), body, 0600); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Date(2026, 12, 2, 12, 0, 0, 0, time.Local)
	if err := CleanupPayloadLogs(now); err != nil {
		t.Fatal(err)
	}
	for _, dropped := range []string{"2026-11-30.jsonl", "2026-12-01.jsonl"} {
		if _, err := os.Stat(filepath.Join(logDir, dropped)); !os.IsNotExist(err) {
			t.Fatalf("%s should be dropped by the size cap, stat err=%v", dropped, err)
		}
	}
	if _, err := os.Stat(filepath.Join(logDir, "2026-12-02.jsonl")); err != nil {
		t.Fatalf("2026-12-02.jsonl should be kept: %v", err)
	}
}

func TestAppendPayloadLogStopsAtDayCap(t *testing.T) {
	dir := t.TempDir()
	oldSQLitePath := SQLitePath
	SQLitePath = filepath.Join(dir, "one-api.db")
	t.Cleanup(func() { SQLitePath = oldSQLitePath })
	// 1MB cap: the second record must be dropped, not appended.
	t.Setenv("PAYLOAD_LOG_MAX_DAY_MB", "1")

	if err := AppendPayloadLog(map[string]string{"body": string(make([]byte, 700*1024))}); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(PayloadLogDir(), time.Now().Format("2006-01-02")+".jsonl")
	first, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if got := first.Size(); got < 700*1024 {
		t.Fatalf("first record should be written, size=%d", got)
	}
	if err := AppendPayloadLog(map[string]string{"body": "x"}); err != nil {
		t.Fatal(err)
	}
	second, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if second.Size() != first.Size() {
		t.Fatalf("record over the day cap must be dropped: size %d -> %d", first.Size(), second.Size())
	}
}

func TestCleanupPayloadLogsKeepsTodayOverSizeCap(t *testing.T) {
	dir := t.TempDir()
	oldSQLitePath := SQLitePath
	SQLitePath = filepath.Join(dir, "one-api.db")
	t.Cleanup(func() { SQLitePath = oldSQLitePath })
	t.Setenv("PAYLOAD_LOG_MAX_TOTAL_MB", "1")

	logDir := PayloadLogDir()
	if err := os.MkdirAll(logDir, 0700); err != nil {
		t.Fatal(err)
	}
	body := make([]byte, 600*1024)
	today := "2026-12-02.jsonl"
	if err := os.WriteFile(filepath.Join(logDir, today), body, 0600); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 2, 12, 0, 0, 0, time.Local)
	if err := CleanupPayloadLogs(now); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(logDir, today)); err != nil {
		t.Fatalf("%s is the only day and must be kept even over the cap: %v", today, err)
	}
}
