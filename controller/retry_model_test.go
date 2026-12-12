package controller

import (
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/QuantumNous/new-api/common"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Explicit-state model checking of the relay retry commit gate.
//
// The production gate has three parts, all in controller/relay.go:
//
//   - responseCommitted(c) (relay.go:73-82) reports whether body bytes (or at
//     least a pre-content frame) already reached the client. SSE headers and
//     keep-alive comments do not count.
//   - allowsEmptyStreamRetry(err, info) (relay.go:84-92) is the single
//     documented exemption: a stream attempt that failed with
//     ErrorCodeEmptyResponse after forwarding at most one pre-content frame may
//     still be retried on another channel.
//   - the loop/decision composition uses those helpers twice: before another
//     attempt (relay.go:221-223) and when downgrading a DecideRelayRetry
//     "retry" action to "stop" (relay.go:269-274).
//
// The tests below enumerate the finite state space of that gate
// (writer state x stream/non-stream x error code x SendResponseCount x client
// liveness x retry index), implement a small reference transition model, and
// assert that the production helpers agree with the model on every state. They
// also replay the relay retry loop's budget/commit structure with the real
// helpers, the real service.RetryParam counter and the real
// service.DecideRelayRetry policy to prove that the retry budget is never
// exceeded and that a pre-content-only empty stream can never be turned into a
// silently empty client body.
//
// The replay mirrors two production details that a hand-written model easily
// gets wrong:
//
//   - the retry decision is the production one. service.DecideRelayRetry is
//     called with the same arguments relay.go:268 uses, so a change in the
//     policy (for example "stop retrying 502") fails this test instead of
//     passing silently against a modelled "always retry".
//   - SendResponseCount is per attempt: relay/common/relay_info.go:275 resets it
//     in InitChannelMeta, which every handler calls before forwarding. The
//     model therefore resets it at the start of each attempt instead of
//     accumulating it, so the budget test cannot explore states production
//     never reaches.
//
// No production code is changed; this is a model-checking test over the
// existing helpers.

// retryModelWriterMode is the writer-state dimension. It mirrors gin's
// responseWriter: Written() is false with Size() == -1 until the header is
// flushed; WriteHeaderNow() makes Written() true with Size() == 0; body bytes
// make Size() > 0. Sizes 1 and 2 are the "1" and "2+" classes of the model.
type retryModelWriterMode int

const (
	retryModelUnwritten retryModelWriterMode = iota
	retryModelHeaderOnly
	retryModelOneByte
	retryModelTwoBytes
)

var allRetryModelWriterModes = []retryModelWriterMode{
	retryModelUnwritten,
	retryModelHeaderOnly,
	retryModelOneByte,
	retryModelTwoBytes,
}

func (m retryModelWriterMode) String() string {
	switch m {
	case retryModelUnwritten:
		return "unwritten"
	case retryModelHeaderOnly:
		return "header_only"
	case retryModelOneByte:
		return "one_byte"
	default:
		return "two_bytes"
	}
}

// committed is the reference model of responseCommitted: body bytes only.
func (m retryModelWriterMode) committed() bool {
	return m == retryModelOneByte || m == retryModelTwoBytes
}

func newRetryModelContext(t *testing.T, mode retryModelWriterMode) *gin.Context {
	t.Helper()
	gin.SetMode(gin.TestMode)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	switch mode {
	case retryModelHeaderOnly:
		c.Writer.WriteHeaderNow()
	case retryModelOneByte:
		_, err := c.Writer.Write([]byte("x"))
		require.NoError(t, err)
	case retryModelTwoBytes:
		_, err := c.Writer.Write([]byte("xy"))
		require.NoError(t, err)
	}
	return c
}

// retryModelErrorKind is the error-state dimension: no error, the documented
// empty-stream code, a generic bad response, and an unrelated code.
type retryModelErrorKind int

const (
	retryModelNoError retryModelErrorKind = iota
	retryModelEmptyResponse
	retryModelBadResponse
	retryModelOtherResponse
)

var allRetryModelErrorKinds = []retryModelErrorKind{
	retryModelNoError,
	retryModelEmptyResponse,
	retryModelBadResponse,
	retryModelOtherResponse,
}

func (k retryModelErrorKind) String() string {
	switch k {
	case retryModelNoError:
		return "no_error"
	case retryModelEmptyResponse:
		return "empty_response"
	case retryModelBadResponse:
		return "bad_response"
	default:
		return "other_response"
	}
}

func retryModelError(kind retryModelErrorKind) *types.NewAPIError {
	switch kind {
	case retryModelNoError:
		return nil
	case retryModelEmptyResponse:
		return types.NewErrorWithStatusCode(errors.New("stream ended before output"), types.ErrorCodeEmptyResponse, http.StatusBadGateway)
	case retryModelBadResponse:
		return types.NewErrorWithStatusCode(errors.New("bad upstream response"), types.ErrorCodeBadResponse, http.StatusBadGateway)
	default:
		return types.NewErrorWithStatusCode(errors.New("unrelated failure"), types.ErrorCodeModelNotFound, http.StatusNotFound)
	}
}

// retryModelState is one point of the enumerated finite state space.
type retryModelState struct {
	retryIndex  int // retryParam.GetRetry(): 0 is the first attempt
	writer      retryModelWriterMode
	stream      bool
	errKind     retryModelErrorKind
	sent        int // relayInfo.SendResponseCount: 0, 1, 2+
	clientAlive bool
}

func (s retryModelState) bodyCommitted() bool { return s.writer.committed() }

// emptyStreamExemption is the specification (not the implementation) of
// allowsEmptyStreamRetry: stream && ErrorCodeEmptyResponse && sent <= 1.
func (s retryModelState) emptyStreamExemption() bool {
	return s.errKind == retryModelEmptyResponse && s.stream && s.sent <= 1
}

// loopGateAllowsAttempt models relay.go:221: another attempt is refused once
// body bytes are committed, except when the empty-stream exemption applies.
// retryIndex == 0 is the first attempt, not a retry, so the gate is not armed.
func (s retryModelState) loopGateAllowsAttempt() bool {
	if s.retryIndex == 0 {
		return true
	}
	return !s.bodyCommitted() || s.emptyStreamExemption()
}

// decisionSurvivesCommitGate models relay.go:272: a "retry" policy decision is
// downgraded to "stop" once body bytes are committed unless the exemption
// applies. This gate is armed after every attempt, including the first one.
func (s retryModelState) decisionSurvivesCommitGate() bool {
	return !s.bodyCommitted() || s.emptyStreamExemption()
}

// reachable encodes the documented producer constraint on the empty-stream
// code: on the stream path ErrorCodeEmptyResponse is only produced by
// service.RetryableEmptyStreamError, which returns nil when the request
// context is already canceled (service/relay_error.go:98; covered by
// service.TestRetryableEmptyStreamErrorRequiresLiveClient). The non-stream
// Gemini producers (relay/channel/gemini/relay-gemini.go:445, relay_responses.go:54)
// run on separate handlers and can never satisfy stream && sent <= 1, so the
// exemption is only reachable for a live client. Dead-client states carrying
// that code are enumerated (the state space stays total) but are unreachable.
func (s retryModelState) reachable() bool {
	return s.clientAlive || s.errKind != retryModelEmptyResponse
}

// withClientAlive returns the same state with a different liveness so the tests
// can show the gate itself is liveness-independent (liveness only affects
// whether the empty-stream error can be produced at all).
func (s retryModelState) withClientAlive(alive bool) retryModelState {
	s.clientAlive = alive
	return s
}

func (s retryModelState) String() string {
	return fmt.Sprintf("retry=%d writer=%s stream=%t err=%s sent=%d alive=%t",
		s.retryIndex, s.writer, s.stream, s.errKind, s.sent, s.clientAlive)
}

// TestRetryModelResponseCommittedMatchesReference verifies the writer half of
// the gate against the reference model: only body bytes (not headers, not a
// negative gin size, not a nil context) commit the response.
func TestRetryModelResponseCommittedMatchesReference(t *testing.T) {
	for _, mode := range allRetryModelWriterModes {
		t.Run(mode.String(), func(t *testing.T) {
			c := newRetryModelContext(t, mode)
			wrote := c.Writer.Written()
			size := c.Writer.Size()

			// Reference: responseCommitted == written && size > 0.
			assert.Equal(t, mode.committed(), wrote && size > 0, "reference model")
			assert.Equal(t, mode.committed(), responseCommitted(c), "production helper")
		})
	}
	// A nil context has not committed anything.
	assert.False(t, responseCommitted(nil))
}

// TestRetryModelAllowsEmptyStreamRetryMatchesReference verifies the exemption
// half of the gate against the reference model over the full (error code,
// stream, SendResponseCount) product: exempt iff
// stream && ErrorCodeEmptyResponse && SendResponseCount <= 1.
func TestRetryModelAllowsEmptyStreamRetryMatchesReference(t *testing.T) {
	for _, errKind := range allRetryModelErrorKinds {
		for _, stream := range []bool{false, true} {
			for sent := 0; sent <= 2; sent++ {
				state := retryModelState{stream: stream, errKind: errKind, sent: sent, clientAlive: true}
				info := &relaycommon.RelayInfo{IsStream: stream, SendResponseCount: sent}
				got := allowsEmptyStreamRetry(retryModelError(errKind), info)

				assert.Equal(t, state.emptyStreamExemption(), got, "state: %s", state)
				// Invariant (ii): the exemption is never broader than documented.
				if got {
					assert.True(t, stream, "exemption requires a stream request, state: %s", state)
					assert.Equal(t, retryModelEmptyResponse, errKind, "exemption requires ErrorCodeEmptyResponse, state: %s", state)
					assert.LessOrEqual(t, sent, 1, "exemption requires <= 1 forwarded frame, state: %s", state)
				}
			}
		}
	}

	// Nil inputs stay false: no accidental exemption without an error/info.
	assert.False(t, allowsEmptyStreamRetry(nil, &relaycommon.RelayInfo{IsStream: true}))
	assert.False(t, allowsEmptyStreamRetry(retryModelError(retryModelEmptyResponse), nil))
}

// TestRetryModelCommitGateExhaustive enumerates the complete finite state space
// of the commit gate and asserts, on every state, that the production helpers
// and their relay.go:221/272 composition agree with the reference transition
// model. It also asserts the four documented safety invariants:
//
//	(i)   no retry after body commit unless the empty-stream exemption applies;
//	(ii)  the exemption only covers stream && ErrorCodeEmptyResponse && sent <= 1;
//	(iii) the gate never widens the retry budget (budget is proven by replaying
//	      the real loop in TestRetryModelRetryBudgetNeverExceeded);
//	(iv)  a pre-content-only empty stream is never treated as a committed body
//	      (i.e. it keeps the retry path open instead of leaking an empty body).
func TestRetryModelCommitGateExhaustive(t *testing.T) {
	const budget = 3 // retry indices 0..budget, the same bound the relay loop uses

	var states, reachable int
	for retryIndex := 0; retryIndex <= budget; retryIndex++ {
		for _, writer := range allRetryModelWriterModes {
			for _, stream := range []bool{false, true} {
				for _, errKind := range allRetryModelErrorKinds {
					for sent := 0; sent <= 2; sent++ {
						for _, clientAlive := range []bool{false, true} {
							state := retryModelState{
								retryIndex:  retryIndex,
								writer:      writer,
								stream:      stream,
								errKind:     errKind,
								sent:        sent,
								clientAlive: clientAlive,
							}
							states++

							c := newRetryModelContext(t, writer)
							info := &relaycommon.RelayInfo{IsStream: stream, SendResponseCount: sent}
							err := retryModelError(errKind)
							committed := responseCommitted(c)
							exemption := allowsEmptyStreamRetry(err, info)

							// Production helpers agree with the reference model.
							assert.Equal(t, state.bodyCommitted(), committed, "responseCommitted on %s", state)
							assert.Equal(t, state.emptyStreamExemption(), exemption, "allowsEmptyStreamRetry on %s", state)

							// relay.go:221 composition: the first attempt is not gated.
							loopAllows := !(retryIndex > 0 && committed) || exemption
							assert.Equal(t, state.loopGateAllowsAttempt(), loopAllows, "loop gate on %s", state)

							// relay.go:272 composition: the commit gate downgrades retry to stop.
							decisionSurvives := !(committed && !exemption)
							assert.Equal(t, state.decisionSurvivesCommitGate(), decisionSurvives, "decision gate on %s", state)

							// The gate predicates do not observe client liveness; liveness
							// only restricts which states the error producer can create.
							other := state.withClientAlive(!clientAlive)
							assert.Equal(t, state.loopGateAllowsAttempt(), other.loopGateAllowsAttempt(), "gate liveness independence on %s", state)
							assert.Equal(t, state.decisionSurvivesCommitGate(), other.decisionSurvivesCommitGate(), "decision liveness independence on %s", state)
							if !state.reachable() {
								continue
							}
							reachable++

							// (i) committed body => no further attempt / no surviving retry,
							// unless the documented exemption applies.
							if committed && !exemption {
								assert.False(t, state.decisionSurvivesCommitGate(), "decision must stop after commit: %s", state)
								if retryIndex > 0 {
									assert.False(t, loopAllows, "loop must not attempt a retry after commit: %s", state)
								}
							}

							// (ii) exemption is exactly stream && empty_response && sent <= 1.
							if exemption {
								assert.True(t, stream && errKind == retryModelEmptyResponse && sent <= 1,
									"exemption narrower than documented: %s", state)
							}

							// (iv) a pre-content-only frame of a failing empty stream must keep
							// the retry path open, so an empty body is never silently leaked.
							preContentOnly := committed && writer == retryModelOneByte && sent <= 1
							if preContentOnly && stream && errKind == retryModelEmptyResponse {
								assert.True(t, state.decisionSurvivesCommitGate(), "empty pre-content stream must stay retryable: %s", state)
								if retryIndex > 0 {
									assert.True(t, loopAllows, "empty pre-content stream must keep the attempt gate open: %s", state)
								}
							}
						}
					}
				}
			}
		}
	}

	// 4 retry indices x 4 writer states x 2 stream x 4 error kinds x 3 sent x 2 liveness.
	require.Equal(t, 768, states)
	// The only unreachable half is clientAlive=false x ErrorCodeEmptyResponse:
	// 4 retry indices x 4 writer states x 2 stream x 3 sent = 96 states.
	require.Equal(t, 768-96, reachable)
}

// retryModelAttemptOutcome is one modeled attempt result: how many frames the
// attempt forwarded before failing (writer bytes and SendResponseCount move
// together, one byte per frame in this model) and how it failed.
type retryModelAttemptOutcome struct {
	frames  int // 0, 1, or 2+ (2 is the payload class)
	errKind retryModelErrorKind
}

// retryModelTrace records the observable decisions of a replayed relay loop.
type retryModelTrace struct {
	attempts int
	// retries is the production service.RetryParam counter observed at the last
	// attempt, not a value derived from attempts: the assertion that it equals
	// attempts-1 is therefore a statement about the production counter
	// advancing exactly once per attempt.
	retries       int
	blockedByGate bool
	blockedState  retryModelState // state observed at the gate that blocked retrying
	// retryAfterBody records that another attempt was started after body bytes
	// had already reached the client, together with the state the decision was
	// taken in.
	retryAfterBody      bool
	retryAfterBodyState retryModelState
	// decisions are the production policy decisions taken after each failed
	// attempt, before the commit gate downgrades them.
	decisions []retryModelDecision
}

// retryModelDecision is one service.DecideRelayRetry call made by the replay.
type retryModelDecision struct {
	retryIndex int
	errKind    retryModelErrorKind
	retryTimes int  // retryBudget - retryIndex, the third argument of the call
	committed  bool // responseCommitted(c) at the decision point
	exempt     bool // allowsEmptyStreamRetry(err, info) at the decision point
	action     string
	reason     string
}

// simulateRetryModel replays the relay run loop (controller/relay.go:212-285)
// with the production helpers, the production service.RetryParam counter and
// the production service.DecideRelayRetry policy. The other loop bodies (channel
// selection, body storage, marketplace checks) can only stop retries earlier;
// none of them can bypass the gate or extend the budget, so they are
// intentionally omitted.
func simulateRetryModel(t *testing.T, budget int, stream bool, outcomes []retryModelAttemptOutcome) retryModelTrace {
	t.Helper()

	c := newRetryModelContext(t, retryModelUnwritten)
	info := &relaycommon.RelayInfo{IsStream: stream}
	retryParam := &service.RetryParam{Ctx: c, Retry: common.GetPointer(0)}

	var trace retryModelTrace
	var lastErr *types.NewAPIError

	// This mirrors `for ; retryParam.GetRetry() <= retryBudget; retryParam.IncreaseRetry()`
	// from relay.go:212 with retryBudget == budget.
	for ; retryParam.GetRetry() <= budget; retryParam.IncreaseRetry() {
		// relay.go:221-223: once body bytes reached the client, do not switch
		// channels unless the empty-stream exemption applies.
		if retryParam.GetRetry() > 0 && responseCommitted(c) && !allowsEmptyStreamRetry(lastErr, info) {
			trace.blockedByGate = true
			trace.blockedState = retryModelState{
				retryIndex:  retryParam.GetRetry(),
				writer:      retryModelWriterModeFor(c.Writer.Size()),
				stream:      stream,
				errKind:     errorKindOf(lastErr),
				sent:        info.SendResponseCount,
				clientAlive: true,
			}
			return trace
		}

		// The attempt starts here. Every handler calls InitChannelMeta, which
		// resets SendResponseCount because it is per-attempt state
		// (relay/common/relay_info.go:275).
		info.SendResponseCount = 0

		// The outcome sequence is indexed by attempt ordinal, not by the retry
		// counter, so a production counter that advanced differently from the
		// number of attempts shows up as a failed assertion instead of an
		// out-of-range index.
		require.Less(t, trace.attempts, len(outcomes), "the loop attempted more times than budget+1")
		outcome := outcomes[trace.attempts]
		for range outcome.frames {
			_, err := c.Writer.Write([]byte("x"))
			require.NoError(t, err)
		}
		info.SendResponseCount += outcome.frames
		trace.attempts++
		trace.retries = retryParam.GetRetry()
		lastErr = retryModelError(outcome.errKind)
		if lastErr == nil {
			// relay.go:259-263: success ends the run.
			return trace
		}

		// relay.go:268: the real policy, called exactly as production calls it.
		decision := service.DecideRelayRetry(c, lastErr, budget-retryParam.GetRetry())
		committed := responseCommitted(c)
		exempt := allowsEmptyStreamRetry(lastErr, info)
		trace.decisions = append(trace.decisions, retryModelDecision{
			retryIndex: retryParam.GetRetry(),
			errKind:    outcome.errKind,
			retryTimes: budget - retryParam.GetRetry(),
			committed:  committed,
			exempt:     exempt,
			action:     decision.Action,
			reason:     decision.Reason,
		})
		// relay.go:269-274: the commit gate downgrades a "retry" to "stop".
		if decision.Action == "retry" && committed && !exempt {
			decision = service.PolicyDecision{Action: "stop", Reason: "response_already_committed", Source: "gateway"}
			trace.blockedByGate = true
			trace.blockedState = retryModelState{
				retryIndex:  retryParam.GetRetry(),
				writer:      retryModelWriterModeFor(c.Writer.Size()),
				stream:      stream,
				errKind:     outcome.errKind,
				sent:        info.SendResponseCount,
				clientAlive: true,
			}
		}
		if decision.Action != "retry" {
			return trace
		}
		if committed {
			// Another attempt is about to start although the body is committed;
			// record the state the decision was taken in so the test can assert
			// the documented exemption on it.
			trace.retryAfterBody = true
			trace.retryAfterBodyState = retryModelState{
				retryIndex:  retryParam.GetRetry(),
				writer:      retryModelWriterModeFor(c.Writer.Size()),
				stream:      stream,
				errKind:     outcome.errKind,
				sent:        info.SendResponseCount,
				clientAlive: true,
			}
		}
	}
	return trace
}

func retryModelWriterModeFor(size int) retryModelWriterMode {
	switch {
	case size < 0:
		return retryModelUnwritten
	case size == 0:
		return retryModelHeaderOnly
	case size == 1:
		return retryModelOneByte
	default:
		return retryModelTwoBytes
	}
}

func errorKindOf(err *types.NewAPIError) retryModelErrorKind {
	switch {
	case err == nil:
		return retryModelNoError
	case err.GetErrorCode() == types.ErrorCodeEmptyResponse:
		return retryModelEmptyResponse
	default:
		return retryModelBadResponse
	}
}

// TestRetryModelRetryBudgetNeverExceeded exhaustively replays the relay retry
// loop for budgets 0..3 and every sequence of modeled attempt outcomes, using
// the production helpers, the production service.RetryParam counter and the
// production service.DecideRelayRetry policy. It proves the loop-level
// invariants:
//
//	(iii) attempts <= budget+1 and retries <= budget, so the retry budget is
//	      never exceeded and the gate cannot extend it;
//	(i)   a retry is never started after body bytes were committed unless the
//	      empty-stream exemption applied at the decision point;
//	(iv)  a failing empty stream whose only forwarded frame is the pre-content
//	      role frame exhausts the budget through retries instead of being
//	      blocked by the commit gate, so the client never receives a silently
//	      empty body from that path.
//
// Because the replay calls the real policy, the assertions below also fail when
// the retry policy itself changes (see the decision loop).
func TestRetryModelRetryBudgetNeverExceeded(t *testing.T) {
	// Attempt alphabet: payload sizes 0/1/2+ and error kinds that can occur on
	// this path. 9 outcomes keep the exhaustive product small (9^4 = 6561).
	outcomes := []retryModelAttemptOutcome{
		{frames: 0, errKind: retryModelNoError},
		{frames: 0, errKind: retryModelEmptyResponse},
		{frames: 0, errKind: retryModelBadResponse},
		{frames: 0, errKind: retryModelOtherResponse},
		{frames: 1, errKind: retryModelEmptyResponse},
		{frames: 1, errKind: retryModelBadResponse},
		{frames: 1, errKind: retryModelOtherResponse},
		{frames: 2, errKind: retryModelBadResponse},
		{frames: 2, errKind: retryModelOtherResponse},
	}

	var traces int
	for budget := 0; budget <= 3; budget++ {
		for _, stream := range []bool{false, true} {
			sequence := make([]retryModelAttemptOutcome, budget+1)
			// Enumerate every outcome sequence of length budget+1 (mixed radix).
			for code := 0; code < retryModelPow(len(outcomes), budget+1); code++ {
				rest := code
				for i := range sequence {
					sequence[i] = outcomes[rest%len(outcomes)]
					rest /= len(outcomes)
				}

				trace := simulateRetryModel(t, budget, stream, sequence)
				traces++

				assert.LessOrEqual(t, trace.attempts, budget+1, "attempts beyond budget, stream=%t budget=%d sequence=%v", stream, budget, sequence)
				assert.LessOrEqual(t, trace.retries, budget, "retries beyond budget, stream=%t budget=%d sequence=%v", stream, budget, sequence)
				// The production counter advanced exactly once per attempt. This
				// compares two independently maintained quantities: the number of
				// attempts the replay ran and the value service.RetryParam reported
				// at the last one.
				assert.Equal(t, trace.attempts-1, trace.retries, "retry/attempt accounting, stream=%t budget=%d sequence=%v", stream, budget, sequence)

				// The replay drives the real policy, so the policy is part of the
				// contract pinned here: with attempt budget left and no committed
				// body, every modeled failure (502 empty response, 502 bad response,
				// 404 model-not-found) must come back as a "retry" action, and with
				// no budget left it must stop. A policy change fails this test.
				for _, decision := range trace.decisions {
					switch {
					case decision.retryTimes <= 0:
						assert.Equal(t, "stop", decision.action,
							"the policy must stop once the attempt budget is exhausted: %+v", decision)
					case decision.committed:
						// The commit gate, not the policy, decides whether a committed
						// body is retried.
					default:
						assert.Equal(t, "retry", decision.action,
							"the policy must retry a modeled failure while budget remains: %+v", decision)
					}
				}

				// (i) a retry started after a committed body must be a state the
				// documented exemption covers. The assertion is made on the state
				// recorded at the decision point, so an exemption that becomes
				// broader than documented (for example one that stops requiring a
				// stream request) fails here.
				if trace.retryAfterBody {
					state := trace.retryAfterBodyState
					assert.True(t, state.stream && state.errKind == retryModelEmptyResponse && state.sent <= 1,
						"a retry after a committed body is only allowed for a stream empty-response attempt that forwarded at most one frame: %s", state)
				}

				// (iv) the commit gate never blocks a pre-content-only empty stream:
				// that state is exactly the exemption allowsEmptyStreamRetry grants.
				if trace.blockedByGate {
					blocked := trace.blockedState
					preContentEmptyStream := blocked.stream && blocked.errKind == retryModelEmptyResponse &&
						blocked.writer == retryModelOneByte && blocked.sent <= 1
					assert.False(t, preContentEmptyStream, "pre-content-only empty stream must not be blocked by the commit gate: %s", blocked)
					assert.True(t, blocked.bodyCommitted(), "the gate only stops committed bodies: %s", blocked)
				}

				// A budget of 0 permits exactly one attempt and no retry.
				if budget == 0 {
					assert.Equal(t, 1, trace.attempts)
					assert.Zero(t, trace.retries)
				}

				// A run that exhausts the budget without success uses every allowed
				// retry (attempts = budget+1, retries = budget).
				if trace.attempts == budget+1 {
					assert.Equal(t, budget, trace.retries)
				}
			}
		}
	}
	require.Equal(t, (retryModelPow(len(outcomes), 1)+retryModelPow(len(outcomes), 2)+retryModelPow(len(outcomes), 3)+retryModelPow(len(outcomes), 4))*2, traces)
}

func retryModelPow(base, exp int) int {
	result := 1
	for range exp {
		result *= base
	}
	return result
}

// TestRetryModelSendResponseCountIsPerAttempt pins the production behaviour the
// replay above models: InitChannelMeta resets SendResponseCount because it is
// per-attempt state (relay/common/relay_info.go:275). If that reset
// disappeared, the replay's per-attempt reset would no longer match production
// and the budget test would be exploring the wrong state space.
func TestRetryModelSendResponseCountIsPerAttempt(t *testing.T) {
	c := newRetryModelContext(t, retryModelUnwritten)
	info := &relaycommon.RelayInfo{IsStream: true, SendResponseCount: 2}

	info.InitChannelMeta(c)

	assert.Zero(t, info.SendResponseCount, "InitChannelMeta must reset the per-attempt frame counter")
}
