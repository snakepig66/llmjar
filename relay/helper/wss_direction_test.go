package helper

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"github.com/stretchr/testify/require"
)

// newWssPair returns a server-side connection that has one client connected to
// it, plus the client side, so a frame can be written and read back.
func newWssPair(t *testing.T) (*websocket.Conn, *websocket.Conn) {
	t.Helper()
	upgrader := websocket.Upgrader{}
	serverConnCh := make(chan *websocket.Conn, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		require.NoError(t, err)
		serverConnCh <- conn
		<-r.Context().Done()
	}))
	t.Cleanup(srv.Close)

	client, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	require.NoError(t, err)
	t.Cleanup(func() { _ = client.Close() })

	server := <-serverConnCh
	t.Cleanup(func() { _ = server.Close() })
	return server, client
}

func newWssContext(t *testing.T, requestedModel string) *gin.Context {
	t.Helper()
	gin.SetMode(gin.TestMode)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodGet, "/v1/realtime", nil)
	common.SetContextKey(c, constant.ContextKeyOriginalModel, requestedModel)
	return c
}

func readFrame(t *testing.T, conn *websocket.Conn) string {
	t.Helper()
	_, data, err := conn.ReadMessage()
	require.NoError(t, err)
	return string(data)
}

// A frame the client sent must reach the upstream byte for byte: rewriting the
// model name there would replace the upstream id with the buyer-facing one and
// break the channel mapping.
func TestWssStringForwardsToUpstreamUnchanged(t *testing.T) {
	server, client := newWssPair(t)
	c := newWssContext(t, "buyer-model-rt")

	frame := `{"type":"response.create","response":{"model":"upstream-secret-model","modalities":["text"]}}`
	require.NoError(t, WssString(c, server, frame))

	require.Equal(t, frame, readFrame(t, client))
}

// A frame the upstream sent must not carry the upstream model name or the
// upstream fingerprint to the client.
func TestWssClientStringHidesUpstreamIdentity(t *testing.T) {
	server, client := newWssPair(t)
	c := newWssContext(t, "buyer-model-rt")

	frame := `{"type":"response.created","response":{"id":"r1","model":"upstream-secret-model","system_fingerprint":"fp_upstream_secret"}}`
	require.NoError(t, WssClientString(c, server, frame))

	got := readFrame(t, client)
	require.NotContains(t, got, "upstream-secret-model")
	require.NotContains(t, got, "fp_upstream_secret")
	require.Contains(t, got, `"model":"buyer-model-rt"`)
	require.Contains(t, got, `"system_fingerprint":"fp_`)
}

// A session.created frame declares the model under session.model, which is a
// client-visible identity path too.
func TestWssClientStringHidesSessionModel(t *testing.T) {
	server, client := newWssPair(t)
	c := newWssContext(t, "buyer-model-rt")

	frame := `{"type":"session.created","session":{"id":"s1","model":"upstream-secret-model"}}`
	require.NoError(t, WssClientString(c, server, frame))

	got := readFrame(t, client)
	require.NotContains(t, got, "upstream-secret-model")
	require.Contains(t, got, `"model":"buyer-model-rt"`)
}
