package common_handler

import (
	"io"
	"net/http"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/marketplace"
	"github.com/QuantumNous/new-api/relay/channel/xinference"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"

	"github.com/gin-gonic/gin"
)

func RerankHandler(c *gin.Context, info *relaycommon.RelayInfo, resp *http.Response) (*dto.Usage, *types.NewAPIError) {
	responseBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, types.NewOpenAIError(err, types.ErrorCodeReadResponseBodyFailed, http.StatusInternalServerError)
	}
	service.CloseResponseBodyGracefully(resp)
	logger.LogDebug(c, "reranker response body: %d bytes", len(responseBody))
	var jinaResp dto.RerankResponse
	if info.ChannelType == constant.ChannelTypeXinference {
		var xinRerankResponse xinference.XinRerankResponse
		err = common.Unmarshal(responseBody, &xinRerankResponse)
		if err != nil {
			return nil, types.NewOpenAIError(err, types.ErrorCodeBadResponseBody, http.StatusInternalServerError)
		}
		jinaRespResults := make([]dto.RerankResponseResult, len(xinRerankResponse.Results))
		for i, result := range xinRerankResponse.Results {
			respResult := dto.RerankResponseResult{
				Index:          result.Index,
				RelevanceScore: result.RelevanceScore,
			}
			if info.ReturnDocuments {
				var document any
				if result.Document != nil {
					if doc, ok := result.Document.(string); ok {
						if doc == "" {
							document = info.Documents[result.Index]
						} else {
							document = doc
						}
					} else {
						document = result.Document
					}
				}
				respResult.Document = document
			}
			jinaRespResults[i] = respResult
		}
		jinaResp = dto.RerankResponse{
			Results: jinaRespResults,
			Usage: dto.Usage{
				PromptTokens: info.GetEstimatePromptTokens(),
				TotalTokens:  info.GetEstimatePromptTokens(),
			},
		}
	} else {
		err = common.Unmarshal(responseBody, &jinaResp)
		if err != nil {
			return nil, types.NewOpenAIError(err, types.ErrorCodeBadResponseBody, http.StatusInternalServerError)
		}
		// MP-HOOK: rerank usage is reported either as total_tokens (Jina/Cohere
		// style) or directly as prompt_tokens (OpenAI-compatible rerankers), and
		// some report both. Backfill PromptTokens from TotalTokens only when it
		// is absent so a real prompt_tokens value is never erased.
		if jinaResp.Usage.TotalTokens > 0 && jinaResp.Usage.PromptTokens == 0 {
			jinaResp.Usage.PromptTokens = jinaResp.Usage.TotalTokens
		}
		// MP-HOOK: a marketplace rerank response without any usage is priced
		// from the pre-freeze input estimate (§3.7). Fill it and mark it
		// estimated so settlement and the consume log agree; non-marketplace
		// behavior is unchanged.
		if marketplace.IsRelayRequest(c) && jinaResp.Usage.PromptTokens == 0 &&
			jinaResp.Usage.TotalTokens == 0 && jinaResp.Usage.InputTokens == 0 {
			estimate := max(info.GetEstimatePromptTokens(), 0)
			jinaResp.Usage.PromptTokens = estimate
			jinaResp.Usage.TotalTokens = estimate
			jinaResp.Usage.BillingUsage = &dto.BillingUsage{
				Semantic:    dto.BillingUsageSemanticOpenAI,
				Estimated:   true,
				OpenAIUsage: &dto.Usage{PromptTokens: estimate, TotalTokens: estimate},
			}
		}
	}

	c.Writer.Header().Set("Content-Type", "application/json")
	c.JSON(http.StatusOK, jinaResp)
	return &jinaResp.Usage, nil
}
