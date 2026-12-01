package middleware

import (
	"bytes"
	"io"
	"net/http"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"

	"github.com/gin-gonic/gin"
)

const (
	payloadLogRequestLimit  = 64 * 1024
	payloadLogResponseLimit = 32 * 1024
)

type payloadLogResponseWriter struct {
	gin.ResponseWriter
	body      bytes.Buffer
	truncated bool
}

func (w *payloadLogResponseWriter) capture(b []byte) {
	remain := payloadLogResponseLimit - w.body.Len()
	if remain <= 0 {
		w.truncated = true
		return
	}
	if len(b) > remain {
		w.body.Write(b[:remain])
		w.truncated = true
		return
	}
	w.body.Write(b)
}

func (w *payloadLogResponseWriter) Write(b []byte) (int, error) {
	w.capture(b)
	return w.ResponseWriter.Write(b)
}

func (w *payloadLogResponseWriter) WriteString(s string) (int, error) {
	return w.Write([]byte(s))
}

func readPayloadLogBody(c *gin.Context) (string, bool) {
	storage, err := common.GetBodyStorage(c)
	if err != nil {
		return "", false
	}
	reader, err := storage.NewReader()
	if err != nil {
		return "", false
	}
	defer reader.Close()
	buf, err := io.ReadAll(io.LimitReader(reader, payloadLogRequestLimit+1))
	if err != nil {
		return "", false
	}
	truncated := len(buf) > payloadLogRequestLimit
	if truncated {
		buf = buf[:payloadLogRequestLimit]
	}
	return string(buf), truncated
}

type payloadLogRecord struct {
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

// PayloadLog stores a bounded plaintext copy of relay requests and responses.
// It is admin diagnostics data and stays on the server filesystem, outside the
// usage database; the API only exposes it to administrators.
func PayloadLog() gin.HandlerFunc {
	return func(c *gin.Context) {
		if !common.PayloadLogEnabled || c.Request.Method != http.MethodPost {
			c.Next()
			return
		}
		requestBody, requestTruncated := readPayloadLogBody(c)
		writer := &payloadLogResponseWriter{ResponseWriter: c.Writer}
		c.Writer = writer
		c.Next()
		status := c.Writer.Status()
		record := payloadLogRecord{
			Timestamp:         time.Now().Unix(),
			RequestID:         c.GetString(common.RequestIdKey),
			Method:            c.Request.Method,
			Path:              c.Request.URL.Path,
			Status:            status,
			UserID:            c.GetInt("id"),
			Username:          c.GetString("username"),
			TokenID:           c.GetInt("token_id"),
			TokenName:         c.GetString("token_name"),
			ChannelID:         common.GetContextKeyInt(c, constant.ContextKeyChannelId),
			ChannelName:       common.GetContextKeyString(c, constant.ContextKeyChannelName),
			Model:             common.GetContextKeyString(c, constant.ContextKeyOriginalModel),
			RequestBody:       requestBody,
			ResponseBody:      writer.body.String(),
			RequestTruncated:  requestTruncated,
			ResponseTruncated: writer.truncated,
		}
		if record.Model == "" {
			record.Model = c.GetString("original_model")
		}
		if err := common.AppendPayloadLog(record); err != nil {
			common.SysError(common.LogText("failed to write payload log: %s", err.Error()))
		}
	}
}
