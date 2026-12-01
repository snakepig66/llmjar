package common

import (
	"os"
	"path/filepath"
	"strings"
	"time"
)

var PayloadLogEnabled bool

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
	dir := PayloadLogDir()
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	line, err := Marshal(record)
	if err != nil {
		return err
	}
	path := filepath.Join(dir, time.Now().Format("2006-01-02")+".jsonl")
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = f.Write(append(line, '\n'))
	return err
}
