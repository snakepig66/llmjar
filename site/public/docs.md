# LLM Jar API 参考（Markdown 版）

本文是面向 AI 编程工具与自动化客户端的纯文本接口文档。交互版见 `/docs`，模型与实时价格见 `/models`。

## 基本概念

LLM Jar 把多家上游模型供应聚合在一个 OpenAI 兼容网关之后：

- **买家**在控制台创建一个 Key，即可用同一个入口调用模型市场里列出的所有模型，按实际 token 用量计费。
- **计费只认成功结果**：上游报错、空响应、被截断的流不产生扣费；争议可在调用记录中追溯，流水为复式账本。
- 模型 ID 以模型市场详情页列出的完整字符串为准。

## 鉴权

所有接口使用 Bearer 鉴权，Key 在控制台 `/console/keys` 创建：

```
Authorization: Bearer <你的Key>
```

Key 可设置消费上限、模型与价格约束；泄露后可在控制台随时禁用。

## 基础地址

```
https://llmjar.com/v1
```

## 核心端点

| 端点 | 说明 |
| :--- | :--- |
| `POST /v1/chat/completions` | 对话补全，OpenAI 协议，支持 `stream: true` |
| `GET /v1/models` | 当前可调用的模型列表 |
| `POST /v1/embeddings` | 文本向量（若模型市场含向量模型） |
| `POST /v1/images/generations` | 图像生成（若模型市场含图像模型） |
| `POST /v1/messages` | Claude 原生协议入口，供 Claude Code 等客户端使用 |

## 快速开始

### curl

```bash
curl "https://llmjar.com/v1/chat/completions" \
  -H "Authorization: Bearer <你的Key>" \
  -H "Content-Type: application/json" \
  -d '{"model":"<模型ID>","messages":[{"role":"user","content":"你好"}]}'
```

### Python（openai SDK）

```python
from openai import OpenAI

client = OpenAI(base_url="https://llmjar.com/v1", api_key="<你的Key>")
response = client.chat.completions.create(
    model="<模型ID>",
    messages=[{"role": "user", "content": "你好"}],
)
print(response.choices[0].message.content)
```

### Node.js（openai SDK）

```js
import OpenAI from "openai"

const client = new OpenAI({
  baseURL: "https://llmjar.com/v1",
  apiKey: "<你的Key>",
})

const response = await client.chat.completions.create({
  model: "<模型ID>",
  messages: [{ role: "user", content: "你好" }],
})
console.log(response.choices[0].message.content)
```

## 常用客户端配置

### Claude Code

```bash
export ANTHROPIC_BASE_URL=https://llmjar.com
export ANTHROPIC_AUTH_TOKEN=<你的Key>
```

### Cursor / 其他兼容 OpenAI 的客户端

- Base URL / API 地址：`https://llmjar.com/v1`
- API Key：控制台创建的 Key
- 模型名：模型市场详情页的完整模型 ID

## 查询账户余额

使用控制台个人访问令牌（Access Token）调用：

```bash
curl "https://llmjar.com/api/user/self" \
  -H "Authorization: Bearer <你的AccessToken>"
```

返回中的 `quota` 字段为账户余额；钱包流水明细见控制台 `/console/wallet`。

## 计费规则

- 按实际用量计费：输入、输出 token 分别计价，价格以模型市场实时展示为准。
- 失败不收费：上游错误、空响应、截断流一律零扣费；已预冻结的额度自动解冻退回。
- 峰谷价格：部分模型存在峰谷分时价格，以调用当时生效的价格为准，流水可查。

## 错误格式

错误响应遵循 OpenAI 错误结构：

```json
{
  "error": {
    "message": "…",
    "type": "…",
    "code": "…"
  }
}
```

常见情况：余额不足返回 402 类错误；模型暂不可用返回 503；鉴权失败返回 401。失败请求均不计费。

## 反馈与状态

- 模型实时健康度、成功率与延迟：模型市场详情页 `/models/<模型ID>`
- 调用记录与逐笔流水：控制台 `/console/records`
