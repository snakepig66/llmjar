# 向量端点

基础地址 `https://llmjar.com/v1`，`Authorization: Bearer <Key>` 鉴权。可用向量模型以 `/models` 市场实时目录为准。

## POST /v1/embeddings

OpenAI 协议文本向量：

```bash
curl "https://llmjar.com/v1/embeddings" \
  -H "Authorization: Bearer <你的Key>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "<向量模型ID>",
    "input": ["第一段文本", "第二段文本"]
  }'
```

- `input` 接受单个字符串或字符串数组，批量数组一次返回多条向量。
- 响应 `data[].embedding` 为 float 数组，维度由模型决定。
- `usage.prompt_tokens` 为计费依据；上游失败零扣费。

向量常用于检索增强（RAG）、语义搜索与聚类；配合客户端库时直接复用 OpenAI SDK 的 `client.embeddings.create` 即可。
