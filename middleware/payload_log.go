package middleware

import (
	"bytes"
	"io"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
)

const payloadLogBodyLimit = 256 * 1024

type payloadLogResponseWriter struct {
	gin.ResponseWriter
	body      bytes.Buffer
	truncated bool
}

func (w *payloadLogResponseWriter) Write(data []byte) (int, error) {
	if w.body.Len() < payloadLogBodyLimit {
		remain := payloadLogBodyLimit - w.body.Len()
		if len(data) <= remain {
			_, _ = w.body.Write(data)
		} else {
			_, _ = w.body.Write(data[:remain])
			w.truncated = true
		}
	} else {
		w.truncated = true
	}
	return w.ResponseWriter.Write(data)
}

func (w *payloadLogResponseWriter) WriteString(data string) (int, error) {
	return w.Write([]byte(data))
}

func truncatePayloadLogBody(data []byte) (string, bool) {
	if len(data) <= payloadLogBodyLimit {
		return string(data), false
	}
	return string(data[:payloadLogBodyLimit]), true
}

// PayloadLog captures plaintext /v1 relay request and response bodies for root
// diagnostics. It restores the request body before the relay reads it and caps
// both copies so prompts cannot grow memory without bound.
func PayloadLog() gin.HandlerFunc {
	return func(c *gin.Context) {
		if !common.PayloadLogEnabled() || c.Request.Method != "POST" || !strings.HasPrefix(c.Request.URL.Path, "/v1") {
			c.Next()
			return
		}
		var requestBody []byte
		if c.Request.Body != nil {
			requestBody, _ = io.ReadAll(c.Request.Body)
			_ = c.Request.Body.Close()
			c.Request.Body = io.NopCloser(bytes.NewReader(requestBody))
		}
		writer := &payloadLogResponseWriter{ResponseWriter: c.Writer}
		c.Writer = writer
		c.Next()

		requestText, requestTruncated := truncatePayloadLogBody(requestBody)
		userId := c.GetInt("id")
		username, _ := model.GetUsernameById(userId, false)
		entry := &common.PayloadLogEntry{
			Timestamp:         common.GetTimestamp(),
			RequestId:         c.GetString(common.RequestIdKey),
			Method:            c.Request.Method,
			Path:              c.Request.URL.Path,
			Status:            writer.Status(),
			UserId:            userId,
			Username:          username,
			TokenId:           c.GetInt("token_id"),
			TokenName:         c.GetString("token_name"),
			ChannelId:         common.GetContextKeyInt(c, constant.ContextKeyChannelId),
			ChannelName:       common.GetContextKeyString(c, constant.ContextKeyChannelName),
			Model:             common.GetContextKeyString(c, constant.ContextKeyOriginalModel),
			RequestBody:       requestText,
			RequestTruncated:  requestTruncated,
			ResponseBody:      writer.body.String(),
			ResponseTruncated: writer.truncated,
		}
		if err := common.AppendPayloadLog(entry); err != nil {
			common.SysError(common.LogText("failed to append payload log: %s", err.Error()))
		}
	}
}
