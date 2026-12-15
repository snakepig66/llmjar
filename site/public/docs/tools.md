# 工具调用（Function Calling）

工具调用通过标准 OpenAI 协议传递，网关原样转发给支持该能力的上游模型。模型是否支持工具调用见其 `/models` 详情页能力标识。

## 请求格式

```bash
curl "https://llmjar.com/v1/chat/completions" \
  -H "Authorization: Bearer <你的Key>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "<模型ID>",
    "messages": [{"role": "user", "content": "北京今天天气如何"}],
    "tools": [
      {
        "type": "function",
        "function": {
          "name": "get_weather",
          "description": "查询城市天气",
          "parameters": {
            "type": "object",
            "properties": {"city": {"type": "string"}},
            "required": ["city"]
          }
        }
      }
    ],
    "tool_choice": "auto"
  }'
```

模型决定调用工具时，响应 `choices[].message.tool_calls` 给出函数名与 JSON 参数；把执行结果以 `role: "tool"` 消息回传继续对话。

## 注意

- 工具定义的 token 计入 prompt 用量，与 OpenAI 行为一致。
- 并行工具调用、强制调用（`tool_choice` 指定函数）是否可用取决于上游模型能力。
- Claude 原生 `/v1/messages` 入口同样转发 `tools` 数组（Anthropic 格式）。
