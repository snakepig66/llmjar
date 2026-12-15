# 图像生成端点

基础地址 `https://llmjar.com/v1`，`Authorization: Bearer <Key>` 鉴权。可用图像模型以 `/models` 市场实时目录为准。

## POST /v1/images/generations

OpenAI 协议图像生成：

```bash
curl "https://llmjar.com/v1/images/generations" \
  -H "Authorization: Bearer <你的Key>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "<图像模型ID>",
    "prompt": "一只在云端奔跑的柴犬，吉卜力风格",
    "n": 1,
    "size": "1024x1024"
  }'
```

响应 `data[].url` 或 `data[].b64_json` 取决于上游供应方；`size`、`quality` 等参数的可用取值随模型而异，以模型详情页说明为准。

图像按次/按分辨率计费，价格见模型市场详情页；生成失败（上游报错、内容审查拦截）不产生扣费。

## POST /v1/images/edits

图像编辑（局部重绘、风格迁移类模型可用时）：multipart 表单上传原图与提示词，字段与 OpenAI 图像编辑接口一致。
