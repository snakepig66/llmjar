package marketplace

// public_events.go — anonymized relay events for the public homepage.
//
// GET /stats/events is a Server-Sent-Events stream: every finished relay
// request emits one {vendor, ok, ms} event so the homepage routing diagram can
// animate real traffic. An event carries nothing that identifies a caller —
// no user, key, token counts, model name, IP or content.
//
// The stream is a best-effort fan-out. Each subscriber owns a buffered channel;
// when a subscriber falls behind (slow client) its oldest events are dropped,
// and when the stream is at capacity new subscribers receive a single
// "capacity" event and the connection closes, so the homepage falls back to
// its 5-second polling. Nothing here blocks the relay path.

import (
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
)

const (
	publicEventQueue     = 64
	publicEventMaxStream = 200
	publicEventKeepAlive = 20 * time.Second
	publicEventMaxAge    = 15 * time.Second
)

// publicRelayEvent is one finished relay request, reduced to its vendor and
// outcome. Vendor is the marketplace vendor slug ("deepseek", "openai", ...)
// or empty when the model does not map to a known vendor.
type publicRelayEvent struct {
	Vendor string `json:"vendor,omitempty"`
	OK     bool   `json:"ok"`
	Ms     int    `json:"ms"`
}

type publicEventSubscriber struct {
	ch     chan publicRelayEvent
	closed chan struct{}
	once   sync.Once
}

func (s *publicEventSubscriber) close() {
	s.once.Do(func() { close(s.closed) })
}

var publicEventHub = struct {
	mu   sync.Mutex
	subs map[*publicEventSubscriber]struct{}
}{subs: make(map[*publicEventSubscriber]struct{})}

// routingVendors are the vendors the homepage routing diagram can light up.
// They mirror ROUTING_NODES in site/src/app/routes/index.tsx; a model that maps
// to none of them emits an event with an empty Vendor and lights nothing.
var routingVendors = []struct {
	vendor string
	match  *regexp.Regexp
}{
	{"deepseek", regexp.MustCompile(`(?i)deepseek`)},
	{"claude", regexp.MustCompile(`(?i)claude`)},
	{"openai", regexp.MustCompile(`(?i)^gpt|^o[1-9]|^chatgpt|^dall-e|^whisper|^tts`)},
	{"gemini", regexp.MustCompile(`(?i)gemini`)},
}

// routingVendorForModel maps a model name to a homepage routing node.
func routingVendorForModel(modelName string) string {
	for _, v := range routingVendors {
		if v.match.MatchString(modelName) {
			return v.vendor
		}
	}
	return ""
}

// PublishRelayEvent is called from the consume-log hook, i.e. once per
// finished relay request. It never blocks.
func PublishRelayEvent(modelName string, ok bool, ms int) {
	vendor := routingVendorForModel(modelName)
	if vendor == "" {
		// Unknown vendors are still published so the diagram can show
		// "other" traffic without naming it.
		vendor = ""
	}
	publicEventHub.mu.Lock()
	defer publicEventHub.mu.Unlock()
	for sub := range publicEventHub.subs {
		select {
		case sub.ch <- publicRelayEvent{Vendor: vendor, OK: ok, Ms: ms}:
		default:
			// Subscriber is behind: drop its oldest event, then retry once.
			select {
			case <-sub.ch:
			default:
			}
			select {
			case sub.ch <- publicRelayEvent{Vendor: vendor, OK: ok, Ms: ms}:
			default:
			}
		}
	}
}

func subscribePublicEvents() (*publicEventSubscriber, bool) {
	publicEventHub.mu.Lock()
	defer publicEventHub.mu.Unlock()
	if len(publicEventHub.subs) >= publicEventMaxStream {
		return nil, false
	}
	sub := &publicEventSubscriber{
		ch:     make(chan publicRelayEvent, publicEventQueue),
		closed: make(chan struct{}),
	}
	publicEventHub.subs[sub] = struct{}{}
	return sub, true
}

func unsubscribePublicEvents(sub *publicEventSubscriber) {
	publicEventHub.mu.Lock()
	delete(publicEventHub.subs, sub)
	publicEventHub.mu.Unlock()
	sub.close()
}

// ClosePublicEventStreams ends every open /stats/events stream. Long-lived SSE
// handlers would otherwise keep http.Server.Shutdown waiting until its timeout
// on every restart; browsers reconnect on their own.
func ClosePublicEventStreams() {
	publicEventHub.mu.Lock()
	subs := make([]*publicEventSubscriber, 0, len(publicEventHub.subs))
	for sub := range publicEventHub.subs {
		subs = append(subs, sub)
	}
	publicEventHub.subs = make(map[*publicEventSubscriber]struct{})
	publicEventHub.mu.Unlock()
	for _, sub := range subs {
		sub.close()
	}
}

// getPublicRelayEvents serves GET /stats/events (no login) as text/event-stream.
func getPublicRelayEvents(c *gin.Context) {
	sub, ok := subscribePublicEvents()
	if !ok {
		// Over capacity: tell the client once and close so it falls back to polling.
		c.Header("Content-Type", "text/event-stream")
		c.Header("Cache-Control", "no-cache")
		c.String(http.StatusOK, "event: capacity\ndata: {}\n\n")
		return
	}
	defer unsubscribePublicEvents(sub)

	c.Header("Content-Type", "text/event-stream")
	c.Header("Cache-Control", "no-cache")
	c.Header("Connection", "keep-alive")
	c.Header("X-Accel-Buffering", "no")
	c.Writer.WriteHeader(http.StatusOK)
	c.Writer.Flush()

	ticker := time.NewTicker(publicEventKeepAlive)
	defer ticker.Stop()

	ctx := c.Request.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case <-sub.closed:
			return
		case ev := <-sub.ch:
			raw, err := common.Marshal(ev)
			if err != nil {
				continue
			}
			if _, err := c.Writer.WriteString("data: " + string(raw) + "\n\n"); err != nil {
				return
			}
			c.Writer.Flush()
		case <-ticker.C:
			if _, err := c.Writer.WriteString(": keep-alive\n\n"); err != nil {
				return
			}
			c.Writer.Flush()
		}
	}
}

// publishRelayEventFromLog is the consume-log hook body. A request counts as
// failed only when its stream ended in an upstream error; a client that
// disconnects on its own is not an upstream failure.
func publishRelayEventFromLog(log *model.Log) {
	if log == nil || log.ModelName == "" {
		return
	}
	raw := strings.TrimSpace(log.Other)
	if raw == "" || raw == "null" {
		PublishRelayEvent(log.ModelName, true, int(log.UseTime)*1000)
		return
	}
	var payload struct {
		Stream struct {
			Status         string `json:"status"`
			ResponseStatus string `json:"response_status"`
			EndReason      string `json:"end_reason"`
		} `json:"stream_status"`
	}
	ok := true
	if common.Unmarshal([]byte(raw), &payload) == nil {
		s := payload.Stream
		upstreamFailed := (s.Status == "error" && s.EndReason != "client_gone") ||
			s.ResponseStatus == "failed" ||
			s.ResponseStatus == "incomplete" ||
			s.EndReason == "eof" ||
			s.EndReason == "scanner_error"
		ok = !upstreamFailed
	}
	PublishRelayEvent(log.ModelName, ok, int(log.UseTime)*1000)
}
