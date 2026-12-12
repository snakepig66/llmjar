package service

import (
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/types"

	"github.com/gin-gonic/gin"
)

// Upstream identity redaction.
//
// The model id sent upstream (the channel's mapping target, or an id an adaptor
// rewrote) must never appear in text that reaches the buyer: an error message,
// a WebSocket error frame, or the content of a user-visible log row. The
// buyer-requested model name is used as the replacement so the text stays
// readable and keeps its meaning ("model X is overloaded" now names the model
// the buyer actually asked for).

// UpstreamModelMask returns the buyer-visible model name and every upstream
// model id that must be rewritten out of client-visible text for this request.
// It returns an empty replacement when the request has no buyer model, in which
// case callers must leave the text untouched.
func UpstreamModelMask(c *gin.Context) (replacement string, names []string) {
	if c == nil {
		return "", nil
	}
	replacement = common.GetContextKeyString(c, constant.ContextKeyOriginalModel)
	if replacement == "" {
		return "", nil
	}

	seen := make(map[string]struct{}, 4)
	add := func(name string) {
		name = strings.TrimSpace(name)
		if name == "" || name == replacement {
			return
		}
		if _, ok := seen[name]; ok {
			return
		}
		seen[name] = struct{}{}
		names = append(names, name)
	}

	// The id the selected channel actually received. UpstreamModelName is a
	// field of the embedded *ChannelMeta, so the getter is used: it is nil-safe.
	if info, ok := common.GetContextKeyType[*relaycommon.RelayInfo](c, constant.ContextKeyRelayInfo); ok && info != nil {
		add(info.GetUpstreamModelName())
	}

	// The channel's mapping target for the requested model, which covers error
	// paths that run before the relay info exists.
	if mapping := common.GetContextKeyString(c, constant.ContextKeyChannelModelMapping); mapping != "" {
		if target := modelMappingTarget(mapping, replacement); target != "" {
			add(target)
		}
	}

	return replacement, names
}

// modelMappingTarget reads target for model out of a channel model-mapping JSON
// document. It returns an empty string when the document cannot be read or the
// model is not mapped.
func modelMappingTarget(mapping string, model string) string {
	var parsed map[string]string
	if err := common.UnmarshalJsonStr(mapping, &parsed); err != nil {
		return ""
	}
	return parsed[model]
}

// MaskUpstreamModelInText rewrites every upstream model id out of text that is
// about to be shown to the buyer or stored in a user-visible log row.
func MaskUpstreamModelInText(c *gin.Context, text string) string {
	replacement, names := UpstreamModelMask(c)
	if replacement == "" || len(names) == 0 || text == "" {
		return text
	}
	return maskModelNames(text, replacement, names)
}

// MaskModelNameInText is the context-free form: it replaces every occurrence
// of the given upstream model ids with the buyer-visible name.
func MaskModelNameInText(text string, replacement string, names ...string) string {
	if replacement == "" || len(names) == 0 || text == "" {
		return text
	}
	return maskModelNames(text, replacement, names)
}

func maskModelNames(text string, replacement string, names []string) string {
	for _, name := range names {
		if name == "" || name == replacement {
			continue
		}
		text = strings.ReplaceAll(text, name, replacement)
	}
	return text
}

// MaskUpstreamModelInError rewrites the upstream model id out of every part of
// an error that can reach the client: the wrapped message and the upstream
// error envelope kept in RelayError (ToOpenAIError/ToClaudeError read their
// message from that envelope, so masking only the wrapped error is not enough).
func MaskUpstreamModelInError(c *gin.Context, apiErr *types.NewAPIError) {
	if apiErr == nil {
		return
	}
	replacement, names := UpstreamModelMask(c)
	if replacement == "" || len(names) == 0 {
		return
	}
	apiErr.MaskModelNames(replacement, names...)
}
