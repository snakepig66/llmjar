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
