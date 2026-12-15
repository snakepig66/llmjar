# 文本对话端点

基础地址 `https://llmjar.com/v1`，一律 `Authorization: Bearer <Key>` 鉴权。模型 ID 以 `/models` 详情页列出的完整字符串为准。

## POST /v1/chat/completions

OpenAI 协议对话补全，最常用的入口。

```bash
curl "https://llmjar.com/v1/chat/completions" \
  -H "Authorization: Bearer <你的Key>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "<模型ID>",
    "messages": [
      {"role": "system", "content": "你是编程助手"},
      {"role": "user", "content": "你好"}
    ],
    "temperature": 0.7
  }'
```

多模态模型直接在 `content` 数组里混排 `image_url`（base64 data URL 或公网 URL），与 OpenAI 视觉输入格式一致。

## 流式输出

请求加 `"stream": true`，响应为 `text/event-stream`，每行 `data: {...}` 增量推送，`data: [DONE]` 结束：

```bash
curl -N "https://llmjar.com/v1/chat/completions" \
  -H "Authorization: Bearer <你的Key>" \
  -H "Content-Type: application/json" \
  -d '{"model":"<模型ID>","stream":true,"messages":[{"role":"user","content":"讲个笑话"}]}'
```

流式计费按上游最终回报的 usage 结算；**流被截断（上游中断、空输出）不产生扣费**。

## POST /v1/messages

Claude 原生协议入口，供 Claude Code 等客户端直连：

```bash
curl "https://llmjar.com/v1/messages" \
  -H "x-api-key: <你的Key>" \
  -H "anthropic-version: 2023-06-01" \
  -H "Content-Type: application/json" \
  -d '{"model":"<claude模型ID>","max_tokens":1024,"messages":[{"role":"user","content":"你好"}]}'
```

注意该入口使用 `x-api-key` 头（Anthropic 惯例），Bearer 头同样被网关接受。

## 用量与错误

- 响应 `usage` 字段返回 prompt/completion token 数，控制台调用记录可逐笔核对。
- 上游报错时网关返回统一错误体 `{"error":{"message":...,"type":...}}`，**失败请求零扣费**。
