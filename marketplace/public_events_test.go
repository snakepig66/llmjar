package marketplace

import (
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
)

func TestRoutingVendorForModel(t *testing.T) {
	cases := map[string]string{
		"deepseek-v4.1-flash-1017": "deepseek",
		"DeepSeek-Chat":            "deepseek",
		"claude-sonnet-4-5":        "claude",
		"claude-opus-4-6":          "claude",
		"gpt-5.2":                  "openai",
		"o3-mini":                  "openai",
		"gemma-3-27b-it":           "",
		"GLM-5.4":                  "",
		"glm-5.4":                  "",
		"hy4-preview":              "",
		"grok-4":                   "",
	}
	for modelName, want := range cases {
		if got := routingVendorForModel(modelName); got != want {
			t.Errorf("routingVendorForModel(%q) = %q, want %q", modelName, got, want)
		}
	}
}

func consumeLog(modelName, other string, useTime int) *model.Log {
	return &model.Log{ModelName: modelName, UseTime: useTime, Other: other}
}

func TestPublishRelayEventFromLogOutcome(t *testing.T) {
	cases := []struct {
		name   string
		log    *model.Log
		wantOK bool
	}{
		{"no stream status", consumeLog("deepseek-chat", `{}`, 3), true},
		{"blank other", consumeLog("deepseek-chat", "", 3), true},
		{"client disconnect is not a failure", consumeLog("deepseek-chat", `{"stream_status":{"status":"error","end_reason":"client_gone"}}`, 3), true},
		{"upstream eof before output", consumeLog("deepseek-chat", `{"stream_status":{"status":"error","response_status":"failed","end_reason":"eof"}}`, 27), false},
		{"upstream stream error", consumeLog("deepseek-chat", `{"stream_status":{"status":"error","errors":["upstream stream error"]}}`, 5), false},
		{"response incomplete", consumeLog("deepseek-chat", `{"stream_status":{"response_status":"incomplete"}}`, 5), false},
		{"healthy stream", consumeLog("deepseek-chat", `{"stream_status":{"status":"ok","end_reason":"done"}}`, 9), true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			sub, ok := subscribePublicEvents()
			if !ok {
				t.Fatal("subscribe failed")
			}
			defer unsubscribePublicEvents(sub)
			publishRelayEventFromLog(tc.log)
			select {
			case ev := <-sub.ch:
				if ev.OK != tc.wantOK {
					t.Fatalf("OK = %v, want %v", ev.OK, tc.wantOK)
				}
			case <-time.After(time.Second):
				t.Fatal("no event published")
			}
		})
	}
}

func TestPublicRelayEventsCarryNoIdentifyingData(t *testing.T) {
	sub, _ := subscribePublicEvents()
	defer unsubscribePublicEvents(sub)
	publishRelayEventFromLog(&model.Log{
		UserId: 42, TokenId: 7, ChannelId: 59, ModelName: "deepseek-v4.1-flash-1017",
		UseTime: 4, PromptTokens: 1200, CompletionTokens: 300,
		Other: `{"stream_status":{"status":"ok"}}`,
	})
	raw, err := common.Marshal(<-sub.ch)
	if err != nil {
		t.Fatal(err)
	}
	body := string(raw)
	for _, secret := range []string{"42", "1200", "300", "deepseek-v4.1", "channel", "token", "user"} {
		if strings.Contains(body, secret) {
			t.Errorf("event leaks %q: %s", secret, body)
		}
	}
	if !strings.Contains(body, `"vendor":"deepseek"`) {
		t.Errorf("event should name the routing vendor: %s", body)
	}
}

func TestPublicEventsOverCapacityClosesWithCapacityEvent(t *testing.T) {
	for i := 0; i < publicEventMaxStream; i++ {
		sub, ok := subscribePublicEvents()
		if !ok {
			t.Fatalf("subscriber %d rejected below capacity", i)
		}
		defer unsubscribePublicEvents(sub)
	}
	rec := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(rec)
	getPublicRelayEvents(ctx)

	if rec.Code != 200 {
		t.Fatalf("status = %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "event: capacity") {
		t.Fatalf("body = %q", rec.Body.String())
	}
}

func TestPublicEventsDropOldestWhenSubscriberIsBehind(t *testing.T) {
	sub, _ := subscribePublicEvents()
	defer unsubscribePublicEvents(sub)
	for i := 0; i < publicEventQueue+5; i++ {
		PublishRelayEvent("gpt-5.2", true, i)
	}
	got := 0
	for {
		select {
		case <-sub.ch:
			got++
		default:
			if got != publicEventQueue {
				t.Fatalf("queued %d, want %d", got, publicEventQueue)
			}
			return
		}
	}
}

func TestClosePublicEventStreamsDropsSubscribers(t *testing.T) {
	sub, ok := subscribePublicEvents()
	if !ok {
		t.Fatal("subscribe failed")
	}
	ClosePublicEventStreams()
	select {
	case <-sub.closed:
	case <-time.After(time.Second):
		t.Fatal("subscriber was not closed")
	}
	publicEventHub.mu.Lock()
	remaining := len(publicEventHub.subs)
	publicEventHub.mu.Unlock()
	if remaining != 0 {
		t.Fatalf("subscribers left after close: %d", remaining)
	}
}
