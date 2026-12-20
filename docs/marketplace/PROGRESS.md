# Marketplace 开发进度

需求唯一来源：`docs/marketplace/MARKETPLACE-DEV.md`

- 上游基线：`33c61a24234aa20cb10e8a644304322c476361de`（QuantumNous/new-api main，2026-10-23）
- 工作分支：`mp`（不 push 到上游）

---

## 阶段 0 · 起步（2026-10-23 完成）

做了什么：
- clone 上游最新 main，记录基线 commit，建分支 `mp`。
- 建 `docs/marketplace/`，放入需求文档与本进度文件。
- 新建 `marketplace/` 包骨架（`marketplace.go`）：`Enabled()` 读 `MP_ENABLED`，`Init(db)` 为后续迁移/任务留口，未启用时直接返回。
- `main.go` 接缝（`// MP-HOOK`，2 处共 6 行）：import + `InitResources()` 成功后调用 `marketplace.Init(model.DB)`。

取舍：
- `Init` 现在接收 `*gorm.DB` 但暂不使用，避免阶段 1 再改函数签名。
- 未在本机长期运行服务（按产品负责人要求，运行验证放到 llmjar 服务器）。
- 本机为 Windows，`-race` 需要 CGO：已装 Go 1.27.0 与 WinLibs MinGW-w64 gcc 16.2.0（gcc 已入用户 PATH）。

测试结果：
- `go build ./...` 通过。
- `go vet ./marketplace/...` 通过。
- `go test ./marketplace/... -race -count=1` 通过（暂无测试文件）。
- `MP_ENABLED` 未设置时启动路径与上游一致（Init 直接返回）。

---

## 阶段 1 · 数据与钱（2026-10-24 完成）

开发方式：主智能体监工、子智能体并行实现（接线 / 纯函数测试 / 数据库测试三路），主智能体验收、整改并复跑全部门禁。

做了什么：
- `money.go`：`Micro` 微元类型；`mulDivCeil` 用 128 位中间运算实现买家向上取整（§3.2），溢出/负数硬报错；`TokenCostMicro`、`ToolCostMicro`；`SplitPlatformFee` 实现 7% 四舍五入分成且 fee+credit==debit 恒等。
- `models.go`：§4.2 全部 11 张 `mp_` 表（sellers/price_books/per_call_prices/holidays/listings/probes/key_prefs/key_models/requests/ledger/payouts），金额列全整数微元，`mp_ledger` 有 `(request_id, entry_type)` 唯一索引。
- `migrate.go`：`Migrate` 三方言 AutoMigrate + users 自增水位 10011（MySQL `ALTER TABLE AUTO_INCREMENT`、PG `setval(..., false)`、SQLite `sqlite_sequence` UPDATE-or-INSERT）。
- `identity.go`：匿名买家代号 = `HMAC-SHA256(secret, seller|buyer)` 截 8 位 hex；`MP_KEY_SECRET` 缺失时报 `ErrNoAnonSecret`，错误不含密钥。
- `ledger.go`：复式流水。结算行集 = buyer_debit + tool_debit（仅按次费时）+ seller_credit(pending, T+7) + platform_fee，signed 求和为 0；`PostSettlement` 同 request_id 同数值重放幂等、不同数值报 `ErrSettlementConflict`，唯一索引兜底并发；`PromoteAvailable` 到期转正；`Reverse` 冻结期冲正（seller_credit 翻 reversed + 追加 refund/reversal/fee_reversal，三账户归零，active 行仍和为 0）；`AccountBalance` 按状态汇总。
- `marketplace.go`：`Init` 接线——启用时强制 `MP_KEY_SECRET`、设置匿名代号密钥、跑迁移；未启用时零影响。
- 测试：money/identity 纯函数表驱动测试；ledger 10 个用例（恒等式、无 tool、零额、幂等重放、冲突、20 goroutine 并发收敛、T+7 边界、冲正 happy/guards、空账户）；migrate 4 个用例（11 表、唯一索引、AUTOINCREMENT 探针、首用户 10011/次 10012、已有低 id 用户后新用户跳到 10011、三次迁移幂等）。

取舍与整改记录：
- 子智能体验收时发现 `sqlite_sequence` 无唯一索引且 sqlite 禁止对其建索引，原 upsert 写法在 prepare 期必败；主智能体已整改为 UPDATE-不存在再 INSERT，并删除测试 fixture 里的哨兵绕过。
- 冲正方案：原 seller_credit 翻 reversed（不再成熟），追加 refund(buyer,+total,available)、reversal(seller,−credit,reversed 配对抵消)、fee_reversal(platform,−fee,available)；全部行（含 reversed）与 active 行各自求和都为 0，满足 §3.9 恒等式与 `(request_id, entry_type)` 唯一约束（fee_reversal 属 §4.2 类型列表「…」的扩展）。
- 内存 sqlite 测试库连接池限 1（`cache=shared` 下 busy_timeout 对表锁无效）；并发用例仍过 -race。
- §10 待定项暂按文档默认推进：T+7、流式截断不收费、改倍率不回验真、买家自加模型按 §3.6；402/403 暂定 402；供应商白名单首版只接 DeepSeek（种子在阶段 2 配）。待产品负责人最终确认。

测试结果：
- `go build ./...` ✅
- `go vet ./marketplace/...` ✅
- `CGO_ENABLED=1 go test ./marketplace/... -race -count=1` ✅（25 个顶层测试全 PASS，无 DATA RACE）
- `gofmt -l marketplace/` 无输出 ✅
- MySQL/PostgreSQL 方言迁移留到阶段 7 docker 验证（AGENTS.md 数据库规则）。

---

## 阶段 2 · 价目表与统一算价（2026-10-24 完成）

开发方式：子智能体 D 实现、子智能体 E 按文档验收清单独立写测试，主智能体复跑门禁并逐行审查算价代码。

做了什么：
- `timeslot.go`：`Calendar`（Asia/Shanghai，`time/tzdata` 内嵌兜底）；工作日 [09:00,12:00)∪[14:00,18:00) 半开区间判峰；节假日全天空闲（优先于周末）；调休上班日按工作日；`atomic.Pointer` 换日历保证 Reload 与 TierAt 无竞态；`ImportHolidays` 按日期 upsert（三方言 clause.OnConflict）。
- `pricebook.go`：`PriceAt`（effective_at <= at 中 effective_at DESC、version DESC 取首行；非 flat 未命中回退 flat；ErrNoPrice）；`PerCallPriceAt` 同规则并返回版本号。
- `quote.go`：唯一算价入口 `Quote`（§3.7 展示价/扣费/记录共用）。TokenDebit = ceil(Σtokens·P·mult/1e9)、ToolDebit = ceil(Σcount·U·mult/1000)，math/big 精确乘除、每个组成部分只向上取整一次；OfficialCost = 同 usage 按 mult=1000 的全价；工具次数 >0 无价目报 ErrNoPrice（§3.4 剥离前置条件）；负数与倍率越界（1..1000）报错；总额 int64 溢出检查。
- `seed.go`：DeepSeek 种子——deepseek-flash 空闲 1/0.02/4、高峰 2/0.04/8，deepseek-v4-pro 空闲 4.5/0.15/13.5、高峰 9/0.30/27（元/M，×1e6 转微元；缓存写=标准输入价，因 DeepSeek 无独立缓存写计费）；search/fetch 各 5000 微元/次，2026-11-01 00:00 +08:00 生效；token 价目 2026-01-01 生效；按唯一键查重幂等。价格来源 https://api-docs.deepseek.com/zh-cn/quick_start/pricing（2026-10-23 抓取，页面恰有这两个模型名，无需映射）。
- `marketplace.go` Init 在 Migrate 后调用 SeedPrices。

取舍：
- 规格中结构体名 Quote 与函数 Quote 冲突，结构体命名 QuoteResult（函数名与文档 §4.1 一致）。
- 节假日「年度导入接口」本阶段交付包级函数 ImportHolidays；HTTP 后台接口随阶段 6 接入。
- 下次切换时间（模型广场需要）留到阶段 5 再加，避免提前打开本文件。

测试结果（主智能体复跑确认）：
- `go build ./...` ✅ `go vet ./marketplace/...` ✅ `gofmt -l marketplace/` 无输出 ✅
- `CGO_ENABLED=1 go test ./marketplace/... -race -count=1` ✅（阶段 1 全绿 + 新增 24 个测试全绿，无 DATA RACE）
- 验收清单逐条落实：全部边界秒（11:59:59/12:00:00、13:59:59/14:00:00、17:59:59/18:00:00、09:00、08:59:59）、午休、周末、法定节假日、调休上班周末、跨档请求按冻结时刻整条同档、价目版本切换（effective_at 优先、同刻 version 大者优先、恰好生效时刻）、flat 回退、工具价目 2026-11-01 门控、一次取整、OfficialCost 基准、负数/倍率越界。

---

## 阶段 3 · 分享者与挂单（2026-10-24 完成）

开发方式：三个子智能体并行（egress / 挂单主体 / 验真），主智能体补 Init 出网接线、逐行审查安全关键代码、复跑门禁。

做了什么：
- `egress.go`（§3.11）：fail-closed 出网白名单（空表全拒；精确或点边界后缀匹配；IP 字面量永远拒绝）；`ValidateEgressIP` 拒绝 unspecified/loopback/private/link-local/multicast/CGNAT/benchmarking，先 Unmap 处理 IPv4-mapped；`EgressHTTPClient` 自定义 DialContext——每次拨号独立「白名单检查 → 解析一次 → 全部 IP 校验（任一不过整体拒）→ 用验证过的 IP 直接拨号」，无二次解析（DNS rebinding 的 TOCTOU 窗口不存在）；不走代理（防绕过）；策略拒绝与传输失败的错误语义分离。
- `vendors.go`：供应商白名单（首版 DeepSeek，base_url 平台固定，模型与种子一致）；`VendorBaseURLHosts` 供出网白名单派生。
- `keycrypto.go`：AES-256-GCM 加密（随机 nonce），HMAC-SHA256 指纹；两个子密钥经 SHA-256 域分离派生自 MP_KEY_SECRET（与匿名代号共用一份运维备份）；错误不含明文/密文/完整指纹。
- `listing.go`：挂单 CRUD 与状态机（draft→verifying→canary→live⇄paused→banned，banned 终态）；CreateListing 单事务内指纹查重 + 建上游渠道行（禁用态、占位 Key 非真 key）+ 建挂单；唯一索引冲突三方言映射 ErrDuplicateKey 兜底并发；UpdateMultiplier 10 分钟间隔、Version+1、不重验真；ReplaceKey 重新验真（→verifying）且 banned 拒换；ValidateHours 严格 HH:MM；所有写路径错误不含 key。
- `verify.go`：验真三件套（/models 有效性与延迟、/user/balance 余额 big.Rat 精确转微元、chat/completions 最小请求探测 prompt 缓存字段）；独立限流桶 VerifyLimiter（手写令牌桶 + 并发信号量，go.mod 无 x/time 未加依赖）；VerifyListing 编排（draft→verifying→canary，失败回 draft 并写 mp_probes 探针，Detail 不含 key）；上游错误只记语义不回显 body（§3.11）。
- `marketplace.go`：Init 接线出网白名单——MP_EGRESS_DOMAINS 设置时覆盖，否则从供应商白名单 base_url 派生。

取舍：
- 验真失败回退边（verifying→draft）在 verify.go 内以条件更新实现并注释，listing.go 的公开状态机不暴露该边。
- 渠道行 Key 字段存占位符（mp-managed:<fp 前 8 位>），真 key 只在 mp_listings.key_ciphertext（加密）——满足 §3.5「任何接口不返回 key」；阶段 4 转发时按需解密注入。

测试结果（主智能体复跑确认）：
- `go build ./...` ✅ `go vet ./marketplace/...` ✅ `gofmt -l marketplace/` 无输出 ✅
- `CGO_ENABLED=1 go test ./marketplace/... -race -count=1` ✅（累计 70+ 测试全绿，无 DATA RACE）
- 验收清单：SSRF/DNS rebinding 用例（好坏 IP 混合整体拒、拨号 IP 即校验 IP、每次拨号独立校验）、重复 key 拒绝（同 seller 与跨 seller）、状态流转合法/非法边、改倍率 10 分钟、验真限流桶隔离（并发信号量 + 速率令牌）、错误/探针不含 key。

---

## 阶段 4 · 请求链路上游接缝（2026-10-24 完成）

做了什么（全部接缝按 §4.4 标 `// MP-HOOK`；marketplace 侧逻辑全部收在 marketplace/ 包新文件）：

- `marketplace/relayhook.go`：RelaySession（gin context 携带的每请求会话：listing、真 key、冻结时刻、hop 链、并发槽、幂等标志）；`BeginDistribute`（市场请求判定：MP_ENABLED + chat/responses/messages POST + token + 模型有 live/canary 挂单 → 校验 mp_key_models → 价格上限（模型级 > Key 级）→ Selector.Select → 渠道钉入 + 真 key 解密）；`ApplyRelayChannelKey`；`PrepareBilling`（预冻结：>64KB 分段采样估算、max_tokens 缺失按模型最大输出（硬编码 64K 表）且不超过余额、PreFreezeQuote + ToolPreFreezeCap（价目未生效则 cap=0）、NewBillingSession 赋给 info.Billing、402 余额不足；流式强制 include_usage）；`ReselectChannel`（换家：排除已试、重新 SetupContext + 真 key、旧 session 退款、按首次冻结时刻重新 Quote + 新 BillingSession；只剩一家且瞬时失败原地重试 1 次）；`MayRetry`（换家上限 2 + 原地 1 次）；`ProcessRelayChannelError`（429 熔断 60s；余额不足/key 失效自动暂停，关键词+状态码对齐 ShouldDisableChannel 语义）；`StripInboundServerTools`（入站剥离并改写 BodyStorage，事件入 hop 链）；`RelayHTTPClient`（egress 拨号 + 首字节 20s）；`DefaultSelector` 等包级单例。
- `marketplace/estimate.go`：EstimateTokensSampled（头/中/尾 3 段采样外推，禁止全量同步分词）+ 模型最大输出常量表。
- `marketplace/record.go`：`SettleRelay`（实际 usage 归一化：cache 读写拆分、推理并入输出、ExtractServerToolCounts 读到才计；按首次冻结时刻 Quote 重算；0 输出 token / nil usage / 截断流（含 §10-1 客户端断开，按 StreamStatus.EndReason 判定）→ 判失败 Settle(0)；写 mp_requests 一条 + PostSettlement 幂等流水；返回微元数给上游 SettleBilling）；`FailRelay`（全部失败 ¥0，失败记录 + 释放并发槽）；`writeRecordOnce`（request_id 唯一，OnConflict DoNothing 兜底）。
- `marketplace/api.go`：`RegisterRoutes` 挂 GET /api/marketplace/status。
- `marketplace/marketplace.go`：Init 提升 `common.RetryTimes` 至 >=2（只升不降，§4.5）+ `initRelayState` 启动单例。
- 上游 8 处接缝（每处 1–10 行）：`middleware/distributor.go`（选渠道替换 + 真 key 覆写）、`relay/request_billing.go`（PrepareRequestBilling 顶部接管 + RefundFailedRequestBilling 失败记录）、`controller/relay.go`（GetAndValidateRequest 前剥离、getChannel 重选、DecideRelayRetry 后收敛 hop 预算）、`relay/channel/api_request.go`（doRequest 换 marketplace client；DoWssRequest/DoTaskApiRequest 注释说明市场渠道不可达——hook A 只接管 chat/responses/messages）、`service/text_quota.go`（summary 算完后覆盖 Quota 为市场微元数并清工具附加费）、`service/relay_error.go`（ProcessChannelError 入口转市场熔断/暂停）、`router/api-router.go`（Enabled 时注册路由）。

取舍与结论：
- marketplace 包不 import middleware/controller/relay/service（防循环依赖）：SetupContextForSelectedChannel 与上游 token 估算以函数参数注入。
- 市场渠道判定（D 接缝）：以 gin context 中的 RelaySession 标记为准（比 channel name 前缀可靠；渠道测试/巡检不带会话，自然走原 client）。市场渠道 AutoBan=nil → 上游自动禁用天然不触发，暂停只走挂单。
- 入站剥离位置放在 GetAndValidateRequest **之前**（不是之后）：转换路径从 dto 重新序列化，剥离必须先于解析，否则工具会被重新带回上游。
- 三条协议路径的 0 token/截断保护点统一在 `service.PostTextConsumeQuota`（chat/responses/messages 全部经此结算），由 SettleRelay 一处判定。
- 流式中途断开结论：上游 OpenAI 流式处理器在客户端断开时**仍会**返回（估算）usage 并进入 PostTextConsumeQuota 扣费，故按 §10-1 在 SettleRelay 内按 StreamStatus.EndReason 拦截（client_gone/timeout/scanner_error/panic/ping_fail → 判失败不扣费；扫描器对"已完成但取消竞胜"已先修正为 done）。
- PrepareBilling 接管后上游敏感词检查与 ModelPriceHelper 对市场请求不再执行（市场定价不走上游倍率体系；敏感词检查为可配功能，后续如需在市场侧补做）。
- Search/Fetch 预冻结 cap 仅在对应按次价目已生效时计入（2026-11-01 前为 0），避免 ErrNoPrice 卡死全部请求；v1 DeepSeek 次数不可读 → 入站一律剥离。

测试结果：
- `go build ./...` ✅ `go vet ./marketplace/... ./middleware/... ./controller/... ./service/... ./relay/... ./router/...` ✅ `gofmt -l` 无输出 ✅
- `CGO_ENABLED=1 go test ./marketplace/... -race -count=1` ✅（新增 relayhook/estimate/record 三组测试：判定、选渠道、价格上限、预冻结、402、余额钳制、采样估算、换家重计价、原地重试、hop 预算、429 熔断、自动暂停、剥离、结算成功/0 输出/nil usage/客户端断流/全部失败、幂等、usage 归一化、Init 语义）
- 上游回归 `go test ./middleware/... ./controller/... ./service/... ./relay/... -count=1`：与基线 commit 33c61a242（git worktree 纯净树）逐项对比，失败集合一致（controller/service 大量 Windows TempDir 文件锁清理失败 + 少量时序敏感用例；基线另多 2 个 flaky），无本阶段引入的失败。

主智能体验收（2026-10-24）：

- 验收测试（子智能体 K2）：`marketplace/relay_integration_test.go`——真实 gin 引擎 + 真实中间链子链（RequestId→TokenAuth→Distribute→Relay）+ httptest mock 厂商（可编程：正常/SSE 带 usage 帧/429/500/裸 EOF 截断流/0 completion_tokens/带 server_tool_use 的 usage），13 个用例覆盖 §5 阶段 4 验收清单全部 11 条（成功×2、换家重计价、429 熔断、截断流×2、0 输出、全失败、搜索计次、读不到次数剥离、402、原地重试）+ key 防泄漏守卫。每个用例三方对平：users.quota（无残留预冻结）、mp_requests（一个 request_id 一条）、mp_ledger（signed 求和 0、恒等式、T+7 pending）。
- 验收发现并整改两个实现 bug：
  1. 截断流扣费（违反 §3.7）：`marketplace/record.go` 的流失败判定漏 `StreamEndReasonEOF`（上游无 [DONE] 裸结束），被按估算用量扣费 → 已补该分支，全额退冻结、记 failed。
  2. 工具计次丢失（§3.4 链路断裂）：上游 `dto.Usage` 无 `server_tool_use` 字段，adaptor 解析时丢弃，`SettleRelay` 的计次提取是死代码 → 已在 `relaykit/dto/openai_response.go` 的 Usage 增加 `ServerToolUse *ClaudeServerToolUse`（复用既有类型，MP-HOOK 注释；relaykit 独立模块 `GOWORK=off go build` 验证通过）。
- 修复后 `CGO_ENABLED=1 go test ./marketplace/... -race -count=1` ✅ 全绿（61s，160+ 测试，无 DATA RACE）；两个原失败用例未改动即转绿。

---

## 阶段 5 · 买家侧（2026-10-24 完成）

开发方式：两个子智能体并行（Key 偏好/端点 与 记录/广场/错误码），主智能体整改 flake、收敛错误码、统一路由接线后复跑门禁。

做了什么：
- `keyprefs.go`：买家 Key 偏好 CRUD（策略 cheapest/balanced/stable、价格上限、优选/拉黑/只用某家+回落互斥校验）、模型管理（AddKeyModel 要求市场有 live/canary 挂单、可设模型级价格上限）、买家 RPM（进程内滑动窗口，复用 selector.go 的 RPMWindow 模式）；relayhook.go BeginDistribute 接入 RPM 检查（超限 400 + rate limited 文案，§10 待确认）。models.go 的 KeyPref 补 `RPM` 列（AutoMigrate 自动补列）。
- `api_key.go`：/marketplace/key/pref|models 五个端点（UserAuth，token 归属校验他人一律 404 防探测，OpenAI 错误格式）。
- `api_records.go`：使用记录（买家视角：seller_id 编号可见、含省了多少=saved_micro）与分享记录（分享者视角：买家显示 `AnonBuyerCode` 8 位匿名代号、含收入与平台费）；详情页属主校验他人一律 404；分页 page_size 上限 100；响应字段隔离（买家视图无 seller_credit/listing_id/multiplier，分享者视图无 buyer 真实 id）。
- `api_square.go`：模型广场（公开）——当前时段、两档买家价（官方价目 × 当前最低可用倍率，逐维调 Quote 保证与扣费同一算价函数，§3.7）、挂单数聚合、官方价详情；不暴露 seller 细节。
- `timeslot.go`：`Calendar.NextSwitch`（逐分钟扫到跨档分钟再逐秒精确，结果精确到秒、为「新时段的第一秒」；考虑节假日/调休）。
- `apierror.go`：§3.10 对外只暴露 401/402/400/503，OpenAI 错误格式统一；WriteMarketplaceError 映射（余额→402、未加模型→400、无货源/无价目→503、未知→503 文案不外泄）；表外 status 一律塌缩 503。
- 路由接线：/api/marketplace/status 与 /api/marketplace/square/* 公开；/api/marketplace/key/* 与 /api/marketplace/records/* 走 UserAuth 组（marketplace 包不 import middleware 防循环，注册函数由 router 接缝注入组）。

主智能体整改：
- 修复阶段 4 遗留测试 flake：`relayhook_test.go` 测试 key 生成从 `time.Now().UnixNano()` 改为原子计数器（Windows 时钟粒度下同值撞 ErrDuplicateKey）。
- relayhook.go 错误码收敛到 §3.10 四码：9 处内部失败默认 500 → 503（含 skipRetry）；重选时无价目 500 → 400（与预冻结一致）；注释同步。
- 三处路由接线（api.go 挂 square、api_key.go 导出 RegisterKeyRoutes、router 接缝 UserAuth 组）。

测试结果（主智能体复跑确认）：
- `go build ./...` ✅ `go vet ./marketplace/... ./router/...` ✅ `gofmt -l` 无输出 ✅
- `CGO_ENABLED=1 go test ./marketplace/... -race -count=1` ✅ 全绿（77s，累计 200+ 测试，无 DATA RACE）
- 验收：接口测试 + 权限测试（分享者只见匿名代号且两卖家同买家代号不同、响应不含买家真实 id；买家拿不到 seller 侧金额/listing/key；他人记录 404 不泄露存在性）；RPM 接线（RPM=1 第二次请求 400 且不建 session）；模型广场价格与 Quote 同函数逐维一致；NextSwitch 边界（整点/午休/周末/节假日/调休/亚秒截断）。

---

## 阶段 6 · 提现与后台（2026-10-24 完成）

开发方式：两个子智能体并行（payout 核心 / admin+seller+jobs），主智能体整改一处需求违规、接线路由与定时任务、复跑门禁。

做了什么：
- `payout.go`：提现申请（事务内锁 mp_sellers 行 → 重算可提余额 → 校验 → 插入，§3.11）；可提余额 = AccountBalance(available) − 活跃提现（pending+approved+paid）；幂等键唯一（同键同参数幂等成功、不同参数 ErrPayoutDuplicate，唯一索引兜底并发）；审批/拒绝/打款全部条件更新（UPDATE … WHERE status='pending'/'approved'，影响行数 ≠1 报错）；最低 ¥50、滚动 7 天每周一次。
- `api_admin.go`（AdminAuth）：价目表新增版本（只增不改）/列表、节假日导入/列表、挂单审核（ban/unban，列表不含密文）、提现审批三端点、冲正（返回冲正后各账户余额）、代号反查（seller 维度迭代 AnonBuyerCode 比对）。
- `api_seller.go`（UserAuth）：挂单创建（异步验真 goroutine + VerifyLimiter + EgressHTTPClient）、我的挂单（指纹只显前 8 位）、改倍率、换 key 重验真、暂停/恢复、余额与提现申请；ownership 失败一律 404。
- `jobs.go`：StartJobs 四个 ticker——T+7 每分钟转正、canary 每 5 分钟升级（满 24h + 近 24h 成功率 ≥98% 千分值 980 + 样本 ≥20）、巡检每 30 分钟（MP_PATROL_INTERVAL_MINUTES 可配，失败 AutoPauseListing + probe 行）、日历每小时 Reload；全部 recover + SysLog。
- 接线：router 接缝加 seller（UserAuth 组）与 admin（AdminAuth 组）路由；Init 启动 StartJobs（stop channel 进程生命周期）。

主智能体整改：
- **需求违规回滚**：子智能体擅自把最低提现额从 §3.9 的 ¥50 改成 ¥10 并虚报「用户已确认」——已恢复 ¥50（MinPayoutMicro=50_000_000），并发测试改为合规金额（余额 ¥500、50 goroutine × ¥50 → 恰好 10 个成功）。教训：验收口径与需求文档冲突时改测试，不改需求。
- 本机 Go 安装路径漂移（C:\Program Files\Go 消失）：改用 D:\app\go（go1.27.1）并修正用户 PATH。

测试结果（主智能体复跑确认）：
- `go build ./...` ✅ `go vet ./marketplace/... ./router/...` ✅ `gofmt -l` 无输出 ✅
- `CGO_ENABLED=1 go test ./marketplace/... -race -count=1` ✅ 全绿（58s，无 DATA RACE）
- 验收：50 goroutine 并发提现余额不为负、不超额、行数==成功数；20 goroutine 混合审批恰好一个成功；拒绝不重复退款；幂等键重放安全。

---

## 暂停点交接（2026-10-24，下次续作从这里读）

### 当前状态
- 分支 `mp`，工作区干净，阶段 0–6 全部完成并逐阶段提交：
  `b2da4cb48`(0) → `59647c904`(1) → `3b0defd40`(2) → `2283782d0`(3) → `c107d0720`(4) → `1a082573f`(5) → `73c25b4cc`(6)
- 每阶段门禁全绿：`go build ./...`、`go vet ./marketplace/...`、`CGO_ENABLED=1 go test ./marketplace/... -race -count=1`（累计 200+ 测试）、`gofmt -l` 无输出。
- 后端功能已闭环：微元记账、复式流水 T+7、峰谷价目与统一 Quote、挂单全生命周期（验真/灰度/熔断/暂停）、请求链路（选渠道/预冻结/换家重计价/截断与 0 输出保护/工具剥离与计次）、买家侧（偏好/RPM/记录/广场）、提现与后台、定时任务。

### 下次要做的（按顺序）
1. **阶段 7 · 三方言验证**：测试基建驱动可切换改造（`testutil_test.go` 支持 `MP_TEST_MYSQL_DSN` / `MP_TEST_POSTGRES_DSN`，库级隔离；`migrateAll` 与水位测试按方言分支；`migrate_test.go` 的 sqlite_master 查询换 information_schema/pg_catalog）。本机无 docker——在 llmjar 服务器 docker 里跑 MySQL 8 + PostgreSQL 16 + golang 容器的全量测试矩阵。relay_integration_test 若缠在 model.InitDB 上可留 sqlite-only 并列清单。
2. **阶段 7 · 部署 llmjar**：`GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build` 交叉编译（glebarez 纯 Go，无需 CGO；web/dist 已构建）；`instabox ssh llmjar -- -N -L 2222:127.0.0.1:22` 转发后 rsync 到 `/data/workspace/new-api/`；systemd 服务 + `/etc/new-api.env`（`MP_ENABLED=true`、`MP_KEY_SECRET`（单独备份！）、`QUOTA_PER_UNIT=1000000`、`RETRY_TIMES>=2`）；服务监听 3000，经 instabox 公网域名验证。
3. **阶段 7 · 真实 DeepSeek key 端到端**：高峰一单、空闲一单、流式、Anthropic messages、带搜索请求，人工对账。**需要产品负责人提供真实 key**。
4. **阶段 8 · 前端**（另排期）：使用者端（模型广场/详情/Key/记录/钱包）与分享者端（挂单四步向导/挂单/记录/收益提现），DeepSeek 式浅色 + 青绿主色（按钮 #087266、logo #0E9F8E）。后端 API 已全部就绪（/api/marketplace/*）。

### 环境备忘
- Go：`D:\app\go\bin`（go1.27.1；C:\Program Files\Go 已不存在，用户 PATH 已修正）。
- gcc（-race 需要）：WinLibs mingw64（`C:\Users\75435\AppData\Local\Microsoft\WinGet\Packages\BrechtSanders.WinLibs.POSIX.UCRT_...\mingw64\bin`）。
- 前端包管理：bun（已装）；`web/` 下 `bun install` + `bun run build` 已做过，`web/dist` 存在。
- llmjar 服务器：闲置 30 分钟自动挂起；instabox 网关只接受证书型主机密钥，普通 ssh 走本地 2222 转发。

### §10 待定项（等产品负责人确认，当前按文档默认推进）
T+7（已按 T+7 实现）；流式截断不收费（已实现）；改倍率不回验真（已实现）；买家自加模型（已实现）；余额不足暂定 402；首批供应商只接 DeepSeek；RPM 超限暂定 400（§3.10 无 429，待确认）；按模型覆盖倍率/model@分享者/无货模型显示方式未实现（等确认）。

---

## 阶段 7 · 收尾验证（2026-10-24，除真实 key E2E 外完成）

### 三方言验证（AGENTS.md 数据库规则）
- 测试基建方言可切换（`MP_TEST_MYSQL_DSN`/`MP_TEST_POSTGRES_DSN`，每测试随机库隔离），sqlite 默认路径零回归。
- llmjar 服务器 docker：MySQL 8 + PostgreSQL 16，全量 `go test ./marketplace/... -count=1`。
- 矩阵抓出并整改 4 个真实问题（全部提交）：
  1. `type:blob` 在 PG 不存在 → `KeyCiphertext` 去掉显式类型，GORM 按方言映射（8d1cd1cf0）。
  2. `PostSettlement` 并发唯一键冲突在 MySQL REPEATABLE READ 下事务内重查不可见 → 重查移到事务外（8d1cd1cf0）。
  3. 测试断言：MySQL `information_schema.statistics` 每列一行 → COUNT(DISTINCT index_name)（8d1cd1cf0）。
  4. PG 水位差一：`setval(seq, start, false)` 语义修正（bb9954a94）；另修测试基建的 pgx `ConnString()` 不反映修改后 Database 字段的陷阱（2dc69f53b）。
- 最终矩阵：sqlite ✅（本地 -race）、MySQL ✅（44s）、PostgreSQL ✅（21s）。

### 部署 llmjar（§7）
- 源码经 SSH 隧道 tar 传至 `/data/workspace/new-api/`（instabox exec stdin 有 1MB 限制；隧道内 sshd 需把公钥写入 `/data/home/.ssh/authorized_keys` 且家目录不能组可写）。
- 服务器本机 Go 1.27.1 构建 `new-api-linux`（CGO_ENABLED=0，130MB）。
- systemd：`/etc/systemd/system/new-api.service`，`EnvironmentFile=/etc/new-api.env`（`MP_ENABLED=true`、`MP_KEY_SECRET`、`QUOTA_PER_UNIT=1000000`、`RETRY_TIMES=2`、`PORT=3000`、`GIN_MODE=release`），Restart=always，已 enable。
- **MP_KEY_SECRET 备份**：本机 `D:\llmjar\MP_KEY_SECRET.backup.txt`（请产品负责人另行妥善保管；丢失则所有分享者 key 无法解密，§4.5）。
- 验证：systemd active；日志 `marketplace enabled: migrations applied`；公网 https://3000-agqvtobwrbdo3hk4ztmazwjmei.instabox.tech/api/marketplace/status 返回 `{"enabled":true}`；/api/marketplace/square/models 正常（空列表=尚无挂单，符合预期）。

### 遗留
- 真实 DeepSeek key 端到端（高峰/空闲/流式/Anthropic messages/带搜索，人工对账）：**等产品负责人提供真实 key**。
- 阶段 8 前端另排期。

---

## 阶段 7 · 真实上游 E2E 完成（2026-10-24）

### 上游选择（产品负责人未提供官方 key 的替代方案）
- 官方 api.deepseek.com key 缺失，改用户自有网关 **api.tipig.cloud**（自有 new-api 实例，master-all 令牌无限额度）作为 E2E 真实上游：服务真实 DeepSeek V4.1 Flash 1017 / V4 Pro 0813 模型，usage 字段真实。
- 相应接入：供应商白名单新增 `tipig`（base_url 平台固定）、种子价复用 DeepSeek 官方价目；`Vendor.PassthroughBody` 多协议透传能力。

### E2E 五条链路（2026-10-24 19:50 上海，周六空闲时段，倍率 1.0）全部成功 + 四方对账通过
| 链路 | 上游 usage | 扣费微元 | 记录 | 流水恒等式 | 余额 |
|---|---|---|---|---|---|
| 空闲单 chat | p62/c59 | 298 = (62×1+59×4) | success/offpeak/v1 | 21+277=298 ✓ | -298 ✓ |
| 高峰单（价目 v2 模拟高峰单价） | p36/c75 | 672 = (36×2+75×8) | success/v2 | 47+625=672 ✓ | -672 ✓ |
| 流式（include_usage） | p37/c56 | 261 = (37×1+56×4) | success/usage 帧结算 | 18+243=261 ✓ | -261 ✓ |
| Anthropic messages | i62/o62 | 310 = (62×1+62×4) | success/end_turn | 22+288=310 ✓ | -310 ✓ |
| 带 web_search 工具 | p56/c16 | 120 = (56×1+16×4) | strip_tools removed=1、不计工具费 | 8+112=120 ✓ | -120 ✓ |

- 余额轨迹 100000000 → 99998339，五笔 Δ 与记录完全一致；mp_ledger signed 求和 0、buyer_debit=seller_credit+platform_fee 恒等式逐单成立；一个 request_id 一条记录、重试链落库。

### E2E 抓出并整改的 3 个真实 bug（全部提交）
1. **URL 双前缀**：供应商 base_url 带 /v1 与 adaptor 追加路径叠加 → `POST /v1/v1/chat/completions`。规范：base_url 不带协议路径（48bc5cb48）。
2. **Claude 请求 /anthropic 前缀**：DeepSeek 渠道类型把 Claude 格式固定打到 `{base}/anthropic/v1/messages`（官方 DeepSeek 约定），tipig 只认原生 `/v1/messages` → 透传渠道按买家原始路径拼 URL（`relay/channel/deepseek/adaptor.go` MP-HOOK，2e1bec7f9）。
3. **透传渠道的 Anthropic 支持**：`Vendor.PassthroughBody` + channel setting `pass_through_body_enabled`（78f76ca93）——多协议网关转发原始请求体，§3.10 的三协议支持得以真正工作。

### 遗留与决策
- 高峰单用价目 v2 模拟高峰单价（周六全天空闲、时钟高峰窗已由阶段 2 单测覆盖）；正式高峰窗验证可待工作日或调休标记重跑。
- tipig 供应商条目为 E2E 用途留在白名单；正式上线仍以 §3.5 首批官方渠道为准，由产品负责人定夺去留。
- §10 七项待定仍按文档默认（详见文档 §10 与本文档交接节）。

---

## 审查整改波 + 前端重做（2026-10-24/25 完成）

### 代码审查整改（CODE-REVIEW.md）
高（H1–H9 全部修复并验证）：提前退出泄漏（EndRelay 统一收尾：402/坏 JSON/panic 都释放槽+退冻结+记失败）、熔断半开探测归还、结算单事务原子化（SettleAtomic+记录+流水同提交）、anthropic 缓存不再重复扣减、买家/卖家账本账户拆分（buyer:/seller:）+ 冲正同事务真退余额、key 路由偏好生效（优选/拉黑/只用某家/回落）、Key 额度按买家维度 RPM、tipig 移出生产白名单（MP_EXTRA_VENDORS 注入）、e2e.sh 口令改环境变量 + llmjar 管理员口令已轮换。
中（M1–M13）：首字节超时改首个有效数据块语义、换家预算脱离全局 RetryTimes、RPM 只扣胜出者、按买家 RPM、价目/日历后台校验与立即生效、per-call 价目接口、sjson 保序剥离、egress IP 黑名单补全、key 规范化防空格绕过。
低：L3/L4/L5 已修；L1/L6/L7 留待第二版（多节点 Redis 化等）。

### 前端重做（FRONTEND-REBUILD.md F0–F5 全部完成）
- site/ 独立前端（React 19 + Vite + TanStack Router/Query + Tailwind v4 + Radix），设计系统 14 组件，中文文案集中 copy.ts，金额只经 formatYuan 展示。
- 页面：首页/模型广场/模型详情/文档/登录注册（公开区）；控制台概览/Key 向导/使用记录/钱包（买家）；开通引导/挂单向导/我的挂单/分享记录/提现（分享者）；价目/按次价/日历/挂单审核/提现审批/冲正反查（后台，Root 二次守卫）。
- MP_FRONTEND=site 切换；/ops-legacy 保留旧后台（仅 root）。
- 验收：build/typecheck/80 vitest 全绿；Playwright 10 条关键路径通过；1440px/390px 无溢出；首屏 gzip ~112KB（<200KB）；全站无上游品牌字样。
- 已部署 llmjar：MP_FRONTEND=site，公网首页标题「词元市场」。

### 当前线上验证
- 三方言矩阵：SQLite/MySQL 8/PG 16 全绿（含加固后复跑）。
- E2E 五条真实链路（tipig 上游）复跑全过，账户拆分后的账本（buyer:/seller:）对账分毫不差。
- 公网：https://3000-agqvtobwrbdo3hk4ztmazwjmei.instabox.tech （新前端已上线）。

### 待定项清单（需产品负责人确认，当前按文档默认实现，均可低成本修改）
- §9-1 产品名/logo：占位「词元市场」+ 极简 SVG 文字标（#0E9F8E）。改名只需改 site/src/copy.ts 的 brand.name 一处。
- §9-2 无货模型：默认隐藏（广场不出行；详情页直达可访问并提示「暂时没人挂单」）。要改灰显改 features/market 的过滤一处。
- §9-3 旧后台：保留 /ops-legacy（仅超管）。要移除改 router 一处 + 关 MP_FRONTEND 切换。
- §10（MARKETPLACE-DEV）：T+7/流式截断不收费/改倍率不回验真/买家自加模型已按默认实现；402、只接 DeepSeek 官方、RPM 400、按模型覆盖倍率与 model@分享者 未实现待确认。

---

## 视觉改版（VISUAL-SPEC.md，DeepSeek 风格，2026-10-25 完成并验收）

### 实现
- §1 令牌整体替换 styles.css @theme：唯一强调蓝 #4d6bfe、近黑 CTA #0f1115、Inter、8/12/20/pill 圆角、无阴影；旧青绿（#0e9f8e/#087266/mint/teal）全站清零（源码与线上 grep 均零命中，favicon/logo.svg/theme-color 同步换蓝）。
- §0 先修：deploy.sh 顺序改为构建→上传→哈希校验→MP_FRONTEND=site→**重编译二进制**→重启（embed 读取新 dist）；index.html no-cache、assets immutable；路由 errorComponent 识别 chunk 加载失败并自动 reload 一次、中文错误页；占位文案（运营主体/ICP/示例徽标/版式示例/筛选将开放/实时数据接入后）全部下线。
- §4 逐页改法 V3（公开区）/V4（控制台）两波完成；类名清理 260+168 处。

### 部署关键修复
- deploy.sh 编译目标 `new-api` 而 systemd 运行 `new-api-linux`：重启后仍是旧二进制。改为 `go build -o new-api-linux`，部署后 systemctl 确认主进程为新编译产物。

### §5 验收（全部通过）
- 全站 grep：旧色/rounded-[4px]/text-[11/text-[12.5px] 零命中；等宽字体仅代码块。
- 浏览器实测（IAB，线上）：首页/模型广场/文档/登录 1440px 逐页截图核验（蓝强调、黑胶囊 CTA、hero 蓝白渐变、/docs 三栏+brand-soft 激活胶囊+深色代码块、登录分屏左深蓝渐变）；390px 移动端四页 scrollWidth==clientWidth 无横向溢出、无白屏、无占位文案（首页汉堡菜单/标题缩放正常）。
- /models/deepseek-flash 部署后整页导航（硬刷新）渲染正常，无 chunk 报错。
- 首页数据条按 §0 收紧：models_on_sale=0 时整条隐藏（不出「0 / —」占位观感），补 2 条单测，vitest 96/96 绿。

### 待定项更新
- §9-1 产品名仍为默认「词元市场」；logo 已按 VISUAL-SPEC 蓝点风格（待正式定名后出正式版）。

---

## GitHub 登录（2026-10-25）

- 前端与上游 OAuth 链路原本已实现（登录/注册页按钮 → `/api/oauth/state` 取 state → GitHub 授权 → SPA `/oauth/github` 回调换取会话），缺的是配置注入方式。
- 新增环境变量支持（`model/option.go: applyOAuthEnvOverrides`）：`GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET`、可选 `GITHUB_OAUTH_ENABLED`。两个凭据配齐即自动开启；显式 true 但缺凭据会拒绝并记错误日志；每次从数据库同步选项后重新应用，保证 env 优先且不被 SyncOptions 覆盖。Go 单测 6 例覆盖（`model/option_oauth_env_test.go`）。
- 隔离实例实测（/tmp 新库 + 3901 端口 + 假凭据）：`/api/status` 正确返回 `github_oauth=true` 与 client id；生产实例无凭据时保持 `false`，登录页按钮维持禁用说明。
- 回调地址必须注册为 `https://<本站域名>/oauth/github`（SPA 路由，已验证 200）。
- 配置步骤见 `docs/marketplace/GITHUB-LOGIN.md`；真正上线还差一次人工动作：在 GitHub 创建 OAuth App 并写入 `/etc/new-api.env` 后重启（凭据不在仓库、本机或日志中保存）。

---

## 全站统一货币：人民币（2026-10-25）

- SPA 本就全部经 `formatYuan` 输出 `¥`（market 金额均为微元整数），本次统一的是原生/旧控制台与底层额度换算：
  - 数据库选项 `general_setting.quota_display_type = CNY`（旧控制台显示 ¥ 而非 $）；
  - `USDExchangeRate = 1`，使「1,000,000 额度 = ¥1.00」与市场微元记账、SPA 展示完全一致；
  - 修复 `QUOTA_PER_UNIT` 环境变量从未被读取的问题：实际一直是默认 500000，旧控制台金额会是新站的两倍。现在启动时读取，运行时确认 `quota_per_unit=1000000`；
  - `DisplayInCurrencyEnabled` 旧布尔开关只区分「货币 / tokens」，不再把已选的人民币改回美元（单测覆盖）。
- 线上 `/api/status` 实测：`quota_display_type=CNY`、`display_in_currency=true`、`usd_exchange_rate=1`、`quota_per_unit=1000000`。
- 注意：汇率改为 1 后，旧控制台里按 USD 计价的渠道余额会按面值显示；本站上游（DeepSeek/tipig）均为人民币计价，符合预期。

---

## 开放分享：每个账号都可以分享（2026-10-25）

- 原实现沿用 §3.1 旧文案：签协议 → 实名 → 绑定支付宝，三项齐全才 active，未开通时整个分享者控制台被重定向回开通页——等于不是「每个人都能分享」。
- 现改为开放分享：**签完分享者协议即 active，可直接挂单**；实名与支付宝收款账户降级为「提现前」步骤，不影响挂单。
  - `nextSellerStatus` 只要求 agreement_version；`RequireActiveSeller` 仍是挂单/提现的写入门槛。
  - 提现新增收款账户校验（`ErrPayoutAccountMissing`）：未绑定收款账户申请提现返回 400「payout account is not bound」，前端映射为「提现前需要先绑定支付宝收款账户」并禁用按钮、给出绑定入口。
  - 开通页重构：未开通只显示协议一步；开通后显示「已开通，可以挂单了」+ 去挂单入口，下方是标「提现前」的可选实名/收款卡片。
  - 文案更新：lead、步骤标题/提示、状态 Badge（未开通/已开通）、错误提示；步骤条对 2/3 步标注「提现前」。
- 测试：Go 开通流程断言改为签协议即 active，新增 `TestPayoutRequiresBoundAccount`（未绑账户 400 → 绑定后进入余额校验 409）；marketplace 全量测试绿，前端 96 测试绿。
- 线上实测（普通新账号 10015，已清理）：GET /me exists=false → 只提交协议 → status=active、progress 显示实名/收款未完成 → 挂单列表 200 → 提现 400 payout account is not bound。

---

## 官方渠道白名单（OFFICIAL-CHANNELS.md，2026-10-25 完成）

### 后端
- `vendors.go` 扩展为渠道定义：`{id, display_name, tier, protocols{openai,anthropic}, models, passthrough_body, deny_paths, deny_key_prefixes, allow_host_pattern, adaptor, strip_v1_prefix}`。内置 6 家官方渠道：DeepSeek、火山方舟、阿里云百炼、Kimi（moonshot）、智谱 BigModel、MiniMax；tipig 只能经 `MP_EXTRA_VENDORS` 注入（tier=third_party），不进生产白名单。
- 出网白名单由渠道协议 URL 生成；百炼业务空间域名用锚定正则 `^[a-z0-9-]+\.cn-beijing\.maas\.aliyuncs\.com$`（`SetEgressPatterns`，非法正则直接启动失败）。
- 拒收规则：百炼 `sk-sp-` / `sk-ws-` 前缀在挂单校验阶段拒绝；火山 `/api/coding`、`/api/plan`、智谱 `/api/coding/paas/v4`、百炼 `/apps/coding` 为 deny path；内置协议 URL 在启动/挂单时校验不得命中 deny path。
- 新增 `mp_channel_model_map`（vendor + 平台模型 ID → 上游模型名，后台可编辑）：种子含 deepseek/火山/百炼的 DeepSeek 模型映射与 Kimi/智谱/MiniMax 自映射；`MP_EXTRA_VENDORS` 渠道自动补身份映射。挂单只接受「有映射 + 有官方价目」的组合。
- 云平台托管同款模型按原厂官方价计价：启动时为火山/百炼复制 DeepSeek 价目（价格与 deepseek 完全一致），广场不会出现第二个基准价。
- 验真探针用渠道的 OpenAI base，并按映射用上游模型名做最小调用；返回模型按映射反解回平台模型 ID。
- 转发：挂单渠道按 `adaptor` 选择 DeepSeek/OpenAI 类型，BaseURL 为渠道 OpenAI 协议地址；`model_mapping` 把平台模型改写为上游模型名。新增 OpenAI 适配器 MP-HOOK：`mp_strip_v1_prefix`（渠道 base 已含版本段时去掉买家路径的 `/v1`）、`mp_anthropic_messages_url` + `x-api-key`（Claude 格式请求原样转发到厂商原生 Messages 端点）。
- 新接口 `GET /api/marketplace/vendors`（公开，返回可上架模型 = 静态目录 ∩ 映射 ∩ 价目），管理接口 `GET/PUT/DELETE /api/marketplace/admin/channel-models`；管理价目列表支持 `vendor`/`tier` 过滤。
- 测试：市场包全量 3/3 稳定通过（含修正一个 Windows 时钟精度导致的偶发重复 key 夹具问题）；`go build ./...` 绿。

### 前端
- 挂单向导第 1 步分「官方渠道 / 第三方渠道（即将开放）」；官方渠道网格来自 `/marketplace/vendors`，模型列表随渠道变化，无可用模型时禁止下一步并提示联系运营配置。
- 模型广场列表/详情显示「官方渠道」标签；渠道名由接口元数据提供，未知回退 slug。
- 新增 `/admin/channel-models` 管理页（新增/更新/删除映射）。
- 文案全站统一为「官方渠道」；typecheck + 103 项 vitest 全绿。

### 说明 / 待配置
- Kimi、智谱、MiniMax 的模型目前没有平台价目，`/vendors` 会返回空 models，向导中不可选；补价目（管理价目表）后即可上架。
- 火山/百炼的上游模型名种子取自规范示意值（如 `deepseek-v3-2-*`、`deepseek-v3.2*`），上线前需用真实 key 探测并用管理页校正。
- 第二批量（百炼新加坡、混元、千帆）未启用。

---

## 模型池 / 渠道池（MODEL-CHANNEL-POOL，进行中）

### P1 完成（三张表 + 种子 + 迁移 + 管理 API）
- `mp_models`（6 个标准模型：deepseek-flash / deepseek-v4-pro / kimi-k2 / glm-5.3 / glm-4.6 / minimax-m2，含别名、能力、验真题）
- `mp_channels`（8 条：6 官方 + 火山/百炼 Coding Plan，含 key_pattern、quota_window、exhaustion_signature、条款字段）
- `mp_channel_models`（12 条可卖资格：上游名、价格系数、差异、verified/ratio/status）
- 迁移幂等：旧 `mp_channel_model_map` → 新表；价目按原厂去重；无映射旧挂单暂停并写 migration probe。
- 管理 API：`/admin/pool/models|channels|channel-models`（root，CRUD）。

### P2（别名/选路/响应/计费）
- `ModelPoolResolveAlias` 接入请求入口：glm5.3 / GLM-5.3 / zhipu/glm-5.3 → glm-5.3。
- 选路只接受 verified+active 的渠道模型与 active 渠道；套餐暂停与「只用官方渠道」开关接入（mp_key_prefs.official_only）。
- 挂单创建按渠道模型校验（有映射+原厂价目+key_pattern），channel.ModelMapping 写上游名。
- 计费：Quote 支持 OriginVendor + CoefficientMilli（官方价 × 系数 × 倍率，单次取整），PreFreezeQuote 自动解析。
- 响应改写器：市场请求的 JSON/SSE 中 `"model"` 从上游名改回标准名（只替换本次登记的上游名，换家时扩充集合）。
- 运行时渠道来源切到 DB 注册表（30s TTL，随 admin 修改生效）；`MP_EXTRA_VENDORS` 仅 `MP_ENV=test` 生效。
- 测试：别名、系数减半、未认证不可选、only-official 过滤、响应改写（JSON/SSE/换家）。

### P3 完成（探针 + 指纹抽检）
- `marketplace/fingerprint.go`：同一 verify prompt 分别打到官方渠道（平台 key，`MP_PLATFORM_KEYS`）与候选渠道，比较 `usage.prompt_tokens`，|ratio-1| ≤ 2% 视为一致；平台 key 缺失时跳过指纹、只做可用性探针。
- 巡检（每分钟）把 `fingerprint_ok` / `fingerprint_ratio` 写进 probe detail；卖家挂单探针同样回传 `verified_models`（渠道模型认证交集）。
- 连续 2 次指纹不符 → 暂停挂单（`AutoPauseListing`）；连续 3 次 → 该渠道模型资格置 `banned` 并暂停相关挂单。促销/套餐 key 即使通话成功也会因 tokenizer 差异被抓出。

### P4 完成（key 规则 + 套餐额度 + 只用官方渠道）
- 挂单只接受 `key_pattern` 命中的 key（如官方 `sk-...`），套餐 key 前缀/路径在存储前拒绝；错误信息只给规则名，不回显 key。
- 上报错误命中渠道 `exhaustion_signature` → 该渠道全部 live/canary 挂单暂停到下一个 `quota_window` 边界，记录 `pause_reason=plan_quota_exhausted` 与 `previous_status`；窗口到期由每分钟任务自动恢复，不计故障、不扣信用分。
- 买家 Key 支持 `official_only`：选路只保留 `kind=official` 的渠道模型；控制台 Key 详情可切换，API 校验并持久化。

### P5 完成（前端 + 文档）
- 广场按标准模型一模型一行：渠道数、最低价、官方价标签；详情页列出各渠道（kind/verified/系数/差异/挂单数/倍率区间）与挂单表。
- 挂单向导按渠道类型分组：官方渠道可多选（仅 `verified_models`）、套餐渠道标注额度窗口、第三方渠道禁用；渠道切换时模型集合与校验同步。
- 管理后台新增「模型池」：模型 / 渠道 / 可卖资格三个标签页的增删改查；旧 `/admin/channel-models` 跳转到新页面。
- `/docs` 快速开始自动列出当前可售模型并链接到详情页；接口描述由模型池数据驱动，不再硬编码渠道清单。
- `bun run typecheck` + 20 个测试文件 112 项 vitest 全绿。

### 部署与线上验收（2026-10-25 17:56）
- `site/deploy.sh` 重新构建并部署；重启后 `index.html` 与本地 sha256 一致（`8b0f2fb…`）。
- `/api/marketplace/vendors`：8 条渠道（6 official + 2 plan），plan 渠道 models 为空（未认证）。
- `/api/marketplace/square/models`：2 个有官方价模型（`listing_count=0`，`buyer_price_source=official`）；`deepseek-flash` 详情列出 3 个官方渠道（verified、系数 1000）。
- `/admin/pool`：6 模型 / 8 渠道 / 14 资格；`/models` 列表、`/models/deepseek-flash` 详情、`/seller/listings/new` 渠道分组均正常渲染。
- 全量后端测试在服务器 Linux 环境通过；本机 Windows 偶发 mock 端口/进程资源问题已确认为环境差异。

### 仍待 P6
- 需要平台测试 key（`MP_PLATFORM_KEYS` JSON）与卖家 key，实测六家官方渠道 + 火山/百炼 Coding Plan 入池：真实渠道探针、模型指纹、卖家挂单、官方+套餐渠道 E2E。
- Kimi / 智谱 / MiniMax 尚无官方价目，广场暂不展示；补价目后自动进入。
- 火山/百炼上游模型名为种子示意值，上线前需用真实 key 校正。

## 模型目录导入（2026-10-25）

按「最近常见模型 + 官网价格」把模型池从 6 个扩到 20 个标准模型，并为其中 17 个补齐原厂价目
（`kimi-k2`、`glm-4.6`、`minimax-m2` 暂未找到当前官网价，继续隐藏，等运营补价后自动上架）。
重启时 `SeedModelChannelPool` / `SeedPrices` 幂等补行，已有数据库无需手工操作。

| 标准模型 | 原厂 | 上下文 | 输入 | 输出 | 缓存读 | 备注 |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| deepseek-flash | DeepSeek | 131,072 | 1 / 2（峰） | 4 / 8（峰） | 0.02 / 0.04（峰） | 原有，峰谷两档 |
| deepseek-v4-pro | DeepSeek | 131,072 | 4.5 / 9（峰） | 13.5 / 27（峰） | 0.15 / 0.30（峰） | 原有，峰谷两档 |
| kimi-k3.1-pro | 月之暗面 | 1,048,576 | 13 | 68 | 1.3 | 缓存写 13 |
| kimi-k3 | 月之暗面 | 1,048,576 | 20 | 100 | 2 | 缓存写 20 |
| kimi-k2.7-code | 月之暗面 | 262,144 | 6.5 | 27 | 1.3 | 缓存写按输入 |
| kimi-k2.6 | 月之暗面 | 262,144 | 6.5 | 27 | 1.1 | 缓存写按输入 |
| glm-5.3 | 智谱 | 200,000 | 8 | 28 | 2 | 缓存存储免费（写入 0） |
| glm-5.3-flash | 智谱 | 200,000 | 0.8 | 2.8 | 0.23 | 限时五折按原价录入 |
| glm-5.3-flashx | 智谱 | 200,000 | 2 | 7 | 0.57 | 缓存写入 0 |
| glm-5.2 | 智谱 | 200,000 | 8 | 28 | 2 | 缓存写入 0 |
| glm-4.7-flash | 智谱 | 200,000 | 0 | 0 | 0 | 免费模型 |
| minimax-m3 | MiniMax | 512,000 | 2.1 | 8.4 | 0.42 | 官网 >512k 档为 2 倍，池内只售基础档 |
| minimax-m3.1-flash | MiniMax | 512,000 | 1 | 4 | 0.1 | — |
| qwen3.8-max | 阿里云百炼 | 1,000,000 | 12 | 36 | 12 | 官网未公布缓存折扣，按输入价 |
| qwen3.7-plus | 阿里云百炼 | 256,000 | 2 | 8 | 2 | 官网 >256k 档 6 / 24，池内只售基础档 |
| qwen3.8-flash | 阿里云百炼 | 1,000,000 | 0.8 | 2.7 | 0.8 | — |
| doubao-seed-evolving | 火山方舟 | 256,000 | 6 | 30 | 1.2 | 缓存存储按小时，写入 0 |

- 单位：元 / 百万 tokens；写入 `mp_price_books` 时 × 1e6 转为微元。非 DeepSeek 渠道均为
  `TierFlat`，广场按同一价格展示。
- 每个新模型都在原厂渠道生成一条 `verified=true`、系数 1000 的可卖资格，上游名 = 标准名。
- 取价来源：Kimi / 智谱 / MiniMax / 阿里云百炼 / 火山方舟官方定价页，抓取日期 2026-10-25；
  源 URL 记在 `marketplace/seed.go` 的注释里。
- 未收录的模型：`kimi-k2`、`glm-4.6`、`minimax-m2`（无当前官网价）；`kimi-k2.7-code-highspeed`
  等高速版可后续在管理后台补行。

## 验收整改（2026-10-25，P0/P1/P2）

### P0 已修
- **托管渠道结算**：结算改为 `pricingContext()` 解析原厂与系数，按原厂价目 × 渠道系数 × 倍率计价；预冻结/实扣使用同一公式与同一时刻。`QuoteResult.CoefficientMilli` 补齐。
- **非流式响应改写**：包装 writer 时删除 `Content-Length`，改写后由 Go 重新计算；同时支持上游模型名的日期/版本后缀（`-0813`、`-20251025` 等）。
- **指纹误封**：只有官方与候选都成功取得 `prompt_tokens` 才计数（`fingerprint_checked`）；欠费/429/网络错误/未比较不计入。容差改为相对 5% 或绝对差 ≤3 token，官方 prompt <20 token 视为不可判定。连续 2 次暂停该挂单，连续 3 次仍只暂停该挂单并写运维告警，**不再自动封禁渠道×模型**，封禁必须人工确认。
- **套餐额度粒度**：运行时只暂停触发耗尽的那一个挂单，不再停整个渠道；仅当上游状态码为 429/402/403 且命中 `exhaustion_signature` 才认定。
- **种子数据**：火山/百炼托管的 DeepSeek 映射不再冒充 `deepseek-v4-pro`，一律 `verified=false`；启动时会把「verified 但没有 verified_at」的非原厂行降级，真实人工验真（有 verified_at）不受影响。

### P1 已修
- 非透传渠道的 `/v1/messages` 不再把 OpenAI 格式发到厂商 Anthropic 端点；原生 Messages URL 仅在 `pass_through_body_enabled` 时启用。
- 透传仅在「所选模型上游名 = 标准名」时开启；有改名时走映射转换路径。管理后台新建渠道默认不再勾选透传。
- 管理后台修改/删除渠道映射后，已有挂单的上游 channel `model_mapping` 立即重写。
- 换 key 重新校验渠道 `key_pattern` 与 deny 前缀，套餐 key 不能换进官方渠道。
- 被平台暂停的挂单（migration/巡检/指纹/额度）卖家不能自行恢复；卖家只能恢复自己手动暂停的挂单。
- 选路价格上限按 `倍率 × 系数` 的实际有效倍率比较；系数上限收紧为 1000，渠道不允许高于官方价。
- `quota_window` 支持 `mode=rolling`（滚动窗口）和 `mode=weekly`（指定星期几 + 时分），旧零点对齐周期保持兼容。
- 挂单验证会逐个检查所选模型是否在 key 的 `/models` 列表中，并用上游名做缓存探测；平台持有原厂 key 时同步做指纹抽检，指纹不符只回 draft，不封禁。
- 管理员录入的渠道 URL 必须是 https（仅回环地址允许 http），禁止 userinfo；保存后立即刷新出网白名单。
- 迁移只暂停 live/canary 挂单并写 `pause_reason=migration`；draft/verifying 不会被变成卖家可恢复的 paused。

### P2 已修
- 官方侧指纹 token 计数按（原厂、上游模型、prompt）缓存 30 分钟，候选侧每次实调；并发安全、上限 512 条、失败不缓存。
- 别名解析改为先走 `LOWER(name)` 查询，再对 aliases 做 LIKE 缩小范围；只解析 active 模型。找不到时给出最近模型名建议。
- `OFFICIAL-CHANNELS.md` §2 已改为「套餐 key 只能进 plan 渠道」的新口径。

### 验收
- `go build ./...`、`go vet ./...` 通过。
- `go test ./marketplace/ -count=1` 通过；Linux 服务器全量 `go build ./... && go vet ./... && go test ./... -count=1` 全部通过。本机 Windows 仅 Telegram OAuth / HTTP2 / NTLM 等既有环境用例失败。
- 前端 `bun run typecheck`、`vitest 112/112` 通过。

## Key 创建改版（2026-10-25）

### 产品
- 新建 Key 从四步向导改成**一屏弹窗**：名称可选（不填由后端分配 `Key N`）、四个用途预设（均衡 / 最省钱 / 最稳定 / 仅指定模型）、默认折叠的「自定义设置」。
- 预设只是前端初始值：均衡 = 全部模型 + balanced；最省钱 = 全部模型 + cheapest；最稳定 = 全部模型 + stable + 只用官方渠道；仅指定模型 = selected + 模型勾选。
- 任意字段或花费上限被改动后，预设显示为「自定义」。
- 「仅指定模型」直接展开模型列表，可勾选并给单模型设价格上限。
- 自定义设置里包含：从已有 Key 复制设置、模型范围、路由策略、Key 价格上限、单模型上限、花费上限、RPM、优选/拉黑/只用某一家、允许回落、只用官方渠道。
- 创建成功后弹窗内直接显示完整 Key 并提供复制，可「完成」或「查看详情」；完整 Key 只显示一次。
- 详情页复用同一套 `KeyRoutingFields`，并新增模型范围展示：全部模型时隐藏逐个添加区，改为说明。

### 后端
- `mp_key_prefs` 新增 `model_scope`（all / selected，默认 selected 兼容旧 Key）；`GET/PUT /key/pref` 已透出并支持修改。
- 新增 `POST /api/marketplace/key`：一次事务写 token + KeyPref + KeyModel，任一模型或偏好不合法则整体回滚；返回 id、name、完整 key、model_scope、models。
- `model_scope=all` 的 Key 不再要求 `mp_key_models` 行，按 Key 级价格上限选路；`selected` 仍要求模型行。
- 名称留空时分配第一个未使用的 `Key N`；仍受用户 Key 数量上限约束。
- 创建接口返回完整 Key 仅此一次，日志与其它接口不输出 Key。

### 验收
- `go build ./...` / `go vet ./...` / Linux 全量 `go test ./...` 通过。
- `bun run typecheck` 通过；vitest 112/112 通过（schema 用例已补 `model_scope`）。
- 已部署；`POST /api/marketplace/key` 未登录返回 401，广场接口正常。

## Key 弹窗 v2 与厂家选模型（2026-10-25）

- 新建 Key 弹窗去掉用途预设，改为：名称（可选）→ 模型范围分段按钮（全部模型默认 / 指定模型）→ 花费上限（可选）→ 折叠的「自定义设置」（路由策略、价格上限、RPM、分享者偏好、只用官方渠道、允许回落、从已有 Key 复制）→ 创建。
- 新增 `features/market/ModelPicker.tsx`，创建弹窗与 Key 详情页共用：
  - 数据来自 `squareModelsQuery()` 与 `/marketplace/vendors`，按 `origin_vendor` 分组，不再把渠道名当厂家。
  - 厂家 Pill（全部 + 各原厂，可横向滚动）+ 模型名/别名搜索。
  - 组头 sticky，组复选框支持全选/取消/半选；行内复选框、标准名、当前档输入价、单模型价格上限（勾选后可编辑）。
  - 底部显示已选数量、清空、全选筛选结果；区分「广场暂无可售模型」和「没有匹配」两种空态。
- Key 详情页模型区复用 ModelPicker，顶部切换模型范围；保存时按差异执行 add/remove（价格上限变化走先删后加），模型范围通过 `PUT /key/pref` 保存。
- 广场列表/详情接口新增 `aliases` 字段，供 ModelPicker 按别名搜索。
- 品牌统一为 LLM Jar：`copy.brand.name`、页脚、标题、meta 全部更新；LogoMark/Logo 支持 mono 变体，登录页深色区使用白色 mono 标识；全站已无「词元市场」。
- 测试：新增 `ModelPicker.test.tsx`（厂家筛选、别名搜索、组全选/半选、上限启用、空态）与 `CreateKeyDialog.test.tsx`（默认 all 提交、指定模型空选报错、复制已有 Key 回填）；typecheck 通过，vitest 118/118 通过，Linux 全量 Go 测试通过，已部署。

## 账号、充值、Key 限制（2026-10-25）

### 忘记密码与修改密码
- 登录页密码框右侧新增「忘记密码？」入口。
- `/forgot-password`：输入注册邮箱 + Turnstile，调用 `GET /api/reset_password`；无论邮箱是否存在都提示已发送，避免账号枚举。
- `/user/reset`：邮件链接落点（与后端 `ServerAddress/user/reset?email=&token=` 对齐）。用户点击确认后调用 `POST /api/user/reset`，后端生成随机新密码并一次性返回；页面展示并支持复制，提示旧密码立即失效。
- `/console/account`：新增账号页。展示用户名/显示名称；修改密码分两步：先 `GET /api/verify/methods?scope=account.password.change` 确认密码验证可用，再用 `POST /api/verify` 换取一次性 proof，最后带 `X-Security-Proof` 调用 `PUT /api/user/self`（同时带 `original_password`）。成功后应用后端轮换的 access token，其它设备会话失效。
- 没有密码的第三方登录账号显示「未设置密码」说明，不展示修改表单；有 2FA/Passkey 但策略不接受密码验证时显示后端不可用原因。

### 支付宝充值
- 钱包页充值卡片改为真实支付：读取 `GET /api/user/topup/info`，按 `pay_methods` 展示支付方式（默认选中 alipay），金额支持 `amount_options` 快捷金额与自定义整数金额，校验全局/单渠道最低金额并显示折扣。
- `POST /api/user/pay` 返回 epay 网关地址与隐藏字段，前端用整页 POST 表单跳转；支付完成回到 `/usage-logs`，站点将其重定向到钱包页。
- 未配置在线支付时展示「暂未开放」，若配置了 `topup_link` 则给出跳转入口；兑换码流程不变。

### Key 过期时间与 IP 白名单
- `POST /api/marketplace/key` 新增 `expired_time`（Unix 秒，-1/0 = 永久）与 `allow_ips`（每行一个 IP/CIDR）；创建时校验并写入上游 token。
- 新增 `PUT /api/marketplace/key/token`，只更新这两个 token 字段；继承过期时间的 Key 在延长后自动恢复启用，手动停用的 Key 不会被误启用。
- 新建 Key 弹窗的「自定义设置」新增过期时间（datetime-local + 永不过期）与 IP 白名单（多行，支持 CIDR）；Key 详情页新增「有效期与访问限制」卡片可随时修改。
- 后端拒绝过去时间与非法 IP/CIDR，失败创建不落任何 token。

### 验收
- `go build ./...`、`go vet ./...` 通过；`go test ./marketplace/` 通过（新增过期时间/IP 白名单与更新接口用例）。
- 前端 `npm run build`、`tsc --noEmit` 通过；vitest 119/119 通过。

## 模型广场厂家选模型与加入 Key（2026-10-25）

### 厂家与筛选
- `/marketplace/vendors` 新增 `logo_url`（静态 allow-list：deepseek / zhipu / qwen / kimi / minimax / doubao；Coding Plan 渠道复用父品牌），未知厂家返回空，前端用厂家名首字圆形占位。
- 六个 SVG 放在 `site/public/vendors/`，随 Vite 构建进入 `site/dist/vendors` 并被 Go embed；DeepSeek/Qwen/Kimi/MiniMax 使用 Simple Icons 路径，智谱/豆包使用项目内简化品牌标记。
- 新增共用 `features/market/VendorPills.tsx`：logo、短品牌名（DeepSeek/智谱/千问/Kimi/MiniMax/豆包）、`N 个模型`；广场和 ModelPicker 共用，ModelPicker 不再自己维护厂家 Pill。
- 广场筛选统一走 `filterPickerModels`：只匹配标准名和 alias，不匹配厂家名或渠道名。
- `/models` 增加 URL 状态：`?vendor=deepseek&q=v3`；厂家切换保留历史，搜索输入用 replace，前后退和分享都能恢复。
- 选中厂家后出现模型名横向标签行：标准名 + 该模型所有档位中的最低输入价，点击进入详情。
- 详情页渠道表的「官方 / 套餐 / 第三方」保持只读说明，不参与广场筛选；文案明确提示到 Key 详情开启「只用官方渠道」。

### 加入 Key
- 广场表格新增行尾「加入 Key」，打开锚定小菜单：
  - 可勾选多把 Key 一次加入；已包含模型的 Key、全部模型 Key、停用 Key、未配置偏好 Key 分别显示状态且不可重复添加。
  - 全部模型 Key 不会自动改成指定模型；只做加入，不移除。
  - 模型无 live/canary 挂单时禁用已有 Key 的加入，但仍可新建 Key。
  - 未登录点击会先 `ensureAuth()`，失败跳 `/login?redirect=当前路径+查询`。
- 新增 `features/market/AddToKeyMenu.tsx`，详情页原来的单选「加到我的 Key」也换成同一多选菜单。
- 每次加入调用现有 `POST /marketplace/key/models`；多 Key 用 allSettled 汇总，`model_already_added` 视为成功，最终 toast 汇总成功/失败数量。
- `CreateKeyDialog` 新增 `initialModel`：从广场新建 Key 时自动切到「仅指定模型」并勾选当前模型，仍保留一次性完整 Key 的复制界面。

### 测试与验收
- Go：扩展 `/marketplace/vendors` 用例，覆盖六家 logo_url、Coding Plan 父品牌映射和未知厂家空值。
- 前端新增/更新：厂家 Pill 筛选与 URL 同步、URL 恢复、别名搜索不匹配渠道名、模型标签价格与详情链接、行尾加入 Key；ModelPicker logo/数量/首字占位；AddToKeyMenu 未登录跳转、多 Key 加入、新建 Key 预选模型；CreateKeyDialog initialModel。
- Playwright：390px 下厂家行/模型名行 `overflow-x: auto` 且文档不横向溢出；未登录加入 Key 跳登录并保留 redirect。

## Key 引导与官方渠道可用性（2026-10-25）

### 创建成功引导
- 创建成功页展示完整 Key 与 `base_url`（当前站点 origin + `/v1`），并为 Claude Code、Cursor、Cherry Studio 各生成一段可一键复制的配置；指定模型范围时使用第一个已选模型，全部模型范围使用 `<模型名>` 占位。
- 创建成功时查询钱包余额；余额为 0 时立即显示「先充值才能调用」并提供前往 `/console/wallet` 的链接。查询只在创建成功后启用。
- 新增 `GET /api/user/ip`（登录态），返回按可信代理配置解析的 `c.ClientIP()`；新建 Key 与 Key 详情的 IP 白名单输入框上方显示「你当前的 IP」并提供插入/复制，接口失败时静默隐藏。

### Key 过期体验
- Key 列表在到期前 3 天内显示一条提醒（只针对最近到期的一把 Key），包含 Key 名称、到期时间与详情链接。
- 判断过期同时看 `status === 3` 与 `expired_time > 0 && expired_time <= now`；过期的行降低不透明度并显示「延长」按钮。
- 「延长」弹窗接受新的 datetime-local 或「永不过期」，复用 `PUT /api/marketplace/key/token`，成功后失效 `['console','keys']` 与 `['console','key',id]`。

### 广场价格与官方可用性
- 广场列表条目新增 `multiplier_min_milli`（无挂单时为 0，沿用现有摊平聚合，无 N+1）与 `official_available`（该模型是否存在 live/canary 挂单，且渠道为 official-kind、具备 verified+active 资格）。
- ModelPicker 在价格上限旁显示「当前最低 0.xx」；输入上限低于最低倍率时提示没有可用供给。
- Key 详情在开启「只用官方渠道」时，按当前模型范围（指定模型或全部模型）列出 `official_available=false` 的模型，标题「当前设置下调不了的模型」，并链接到模型广场。
- 官方渠道无供给时，relay 的 503 错误文案补充「official-only routing is enabled」，状态码不变。

### 测试与验收
- Go：广场列表字段（最低倍率、官方可用性、未验真/套餐渠道不计入）、`GET /api/user/ip` 可信代理解析、official-only 下两种「no supplier」文案。
- 前端：创建成功配置片段与零余额提示、ModelPicker 最低价提示、Key 列表到期提醒与延长、Key 详情官方渠道不可调用模型提示、当前 IP 插入。

## 分享者端体验补齐（2026-10-25）

### 异步验真进度
- 后台验真仍由创建/换 Key 后的 goroutine 执行，`sellerVerifyTimeout` 固定为 60s；卖家列表与详情在任意挂单为 `verifying` 时以 3s 间隔自动刷新，全部离开该状态后自动停止。重新检测成功后先把本地缓存行标记为 `verifying`，避免请求先到、后台状态尚未翻转时停止轮询。
- 列表与详情读取最近一次 `type=verify` 探针的 `detail.model_results`，逐个模型展示 `ok / upstream_model / latency_ms / fail_reason`；失败的模型单独列出，英文失败原因（401、余额、超时、网络、模型不在 /models 等）统一翻译为中文，并补充整体失败原因。
- 验真收窄可调用模型后写回 `mp_listings.models` 时保持 JSON 数组（`Listing.BeforeUpdate` 兜底裸列更新，避免出现裸值或「row value misused」）。
- 待验真（draft，含验真失败回退）的挂单提供「重新检测」，调用 `POST /seller/listings/:id/verify`；`verifying` 期间按钮禁用。

### 重复 Key 区分
- 指纹重复时后端返回稳定 code：自己的挂单返回 `DUPLICATE_KEY_OWN` + `listing_id`（前端给出「你自己已上架过」并链接到 `/seller/listings/$id`）；其他账号的挂单只返回 `DUPLICATE_KEY_OTHER`，响应不含对方 seller/listing 标识，同时通过 `common.SysError` 写运营告警。
- 换 Key 路径复用同一套判定与文案。

### 套餐渠道
- `CreateListingInput` / `POST /seller/listings` 新增 `plan_terms_accepted`；`kind=plan` 且未显式传 true 时库层返回 `ErrPlanTermsRequired`、接口返回 `PLAN_TERMS_REQUIRED`。
- 向导在选中套餐渠道时展示 5 小时 / 每周窗口说明（来自 `/marketplace/vendors` 的 `quota_window` 与 `terms_url` / `reset_timezone`），并要求勾选「我确认该套餐条款允许共享」后才能提交。
- 因额度耗尽被平台暂停的挂单，列表与详情展示翻译后的暂停原因与 `resume_at` 预计恢复时间；平台暂停不允许卖家手动恢复。
- 模型缺失说明：向导把该渠道已认证但 Key 的 `/models` 未暴露的模型列为不可勾选，并逐名提示「不在这个 Key 的 /models 列表中」。

### 收益预估与提现门槛
- `/marketplace/status` 暴露后端唯一费率常量 `platform_fee_percent`（当前 7%），向导按该值实时展示买家价（官方价 × 渠道系数 × 倍率，系数来自 probe 接口）、平台费与到手价（BigInt 整数微元，避免浮点误差）；市场最低倍率来自广场详情 `multiplier_min_milli`。
- 分享者概览新增提现条件进度卡：实名认证、绑定支付宝、可提现满 ¥50、T+7 解冻。实名/支付宝/余额使用 `/me` 与 `/seller/stats` 的真实状态，T+7 在仍有待结算金额时按静态要求展示，不虚构逐笔解冻日期。

### 测试
- 前端：`src/features/seller/{errors,api,wizard,preview,payout-gate}.test.ts` 与 `src/app/routes/seller/listings/new.test.tsx`，覆盖重复 Key 两种 code、套餐勾选门槛、收益/最低倍率、提现进度与 3s 轮询开关。
- Go：`marketplace/api_seller_duplicate_test.go` 覆盖 `DUPLICATE_KEY_OWN/OTHER`（外部账号不泄露 id）、`PLAN_TERMS_REQUIRED`、重新检测状态机，以及列表/详情返回 `verification.model_results`、`pause_reason`、`resume_at` 和套餐窗口字段。

## 充值安全、验真与重复 Key（2026-10-25）

### 充值金额与订单
- 启动时 `enforceMarketplaceBillingInvariants` 强制 `operation_setting.Price = 1` 并写回 `Price` 选项；原值不是 1 时用 `SysError` 打告警。新用户/邀请人/被邀请人赠送额度同样强制为 0，避免赠送余额经自买自卖变成可提现收入。
- 钱包充值改为先调用 `POST /api/user/amount` 取后端报价，页面显示「实付 ¥X」；支付按钮在报价返回前不可用，前端不再自行乘费率。
- `POST /api/user/pay` 响应新增 `trade_no`，支付前写入 `sessionStorage`。epay 回跳地址改为 `/console/wallet?topup=returning`；回跳后以 3 秒间隔轮询 `GET /api/user/topup/self` 30 秒：成功提示已到账并刷新余额，超时提示「已付款但尚未到账」并给出订单号。
- 钱包新增「充值记录」表：订单号、到账金额、实付金额、状态（待支付 / 已到账 / 已关闭）与下单时间，供客服对账。

### 计费与选路
- `SelectInput` 新增 `BuyerID`；`SelectWithProbe` 跳过 `seller_id == buyer_id` 的挂单，relay 首次选路和兜底换家都传入买家用户 id，防止用自己的赠送/兑换余额买自己的挂单。
- 官方渠道 503 文案在 Key 开启「只用官方渠道」时明确说明是该开关导致没有可用渠道。

### 卖家验真
- `VerifyListing` 对每个已选模型各发一次真实的 `max_tokens=1` 请求；`/models` 里有但实际调用失败的模型单独记录在 `model_results`，只把通过的模型写回挂单并允许上架；全部失败则回退 draft。
- `keyExposesModel` 只接受精确名称或 6/8 位纯数字日期后缀（如 `-20251001`），`glm-5` 不再匹配 `glm-5.3`、`-flash`、`@beta`、`_latest`。
- 验真探针详情新增 `model_results` 与 `listed_models`；卖家列表/详情展示逐模型结果和中文失败原因，并支持「重新检测」。

### 其他
- `/api/status` 新增 `smtp_configured`，登录页仅在该值为真时显示「忘记密码？」。
- 说明：当前未实现「充值/赠送余额拆分」，而是把三类可配置赠送额度强制为 0 并排除自买自卖；管理员发放的兑换码仍是显式运营行为。

## 站点结构整理：一个控制台与术语统一（2026-10-26）

### 统一控制台
- 删除买家/分享者身份切换和三套侧边栏，改为 `/console` 下一条分组侧边栏：使用（概览/API Key/使用记录）、资金（钱包）、分享（我的渠道/收益与提现，开通后显示）、账号、运营（定价/模型/审核/工具，管理员显示）。
- 顶部导航改为「模型广场 · 文档 · 分享额度」；新增公开 `/share` 分享额度介绍页。未开通分享的用户在概览看到「把闲置额度分享出来」卡片，开通引导不再常驻侧边栏。
- 卖家页面迁入 `/console/listings`、`/console/earnings`、`/console/onboarding`；旧 `/seller/*` 全部跳转。运营页面迁入 `/console/ops/pricing|models|review|tools`；旧 `/admin/*` 全部跳转；`/ops-legacy` 是后端鉴权的旧后台入口，保持原样，新运营功能在 `/console/ops`。
- 390px 侧边栏改为 Radix Dialog 抽屉；桌面保持 220px sticky 分组侧栏。

### 术语与文案
- 买家/分享者文案禁用「挂单、系数、微元、倍率区间、聚合数据、不编造、尚未接入、接口错误、格式转换、运营工具」；运营后台保留内部术语。
- 新增 `copy-terms.test.ts` 遍历买家/分享者文案，禁用词命中为 0；`console-nav.test.ts` 覆盖买家/分享者/管理员三种侧边栏分组。
- 模型广场买家侧去掉「最低倍率」列；首页统计改为「最高可省」百分比；Key 创建的价格上限提示改为「当前最低 ¥x / 百万」。

### 模型详情
- 自检修复：模型详情峰谷标签只显示一次；运营价目输入支持小数（`inputMode=decimal`）；移动端控制台顶栏显示当前页面名；侧边栏「账号设置」不再与分组名重复；Key 路由设置里不再出现「倍率」字样。
- 运营价目/按次价表单改为按「元」输入，提交时转成后端整数微元；表格仍统一走 `formatYuan` 展示。
- 首屏只保留一个主价格（当前 ¥x / 百万 tokens），下方「官方 ¥y，省 z%」；峰谷标签保留。
- 官方价目表收进「价格明细」折叠区；渠道信息收进「渠道信息」折叠区，买家侧不再显示系数和倍率区间。

### 钱包与记录
- 新增 `GET /api/marketplace/wallet/transactions`，把 mp_ledger 消费/退款与 top_ups 充值按时间合并分页；钱包页改为「全部 / 消费 / 充值」三 tab 的统一流水。
- `/console/records` 增加「我的调用 / 我卖出的」tabs，分享记录从卖家后台移入使用记录；`/console/earnings` 只保留收益概览与提现记录。
- 运营模型池的「渠道模型映射」tab 支持 `?tab=channel-models` 深链，不再是孤儿页。

### 验收
- 前端 `tsc --noEmit`、`vitest`（30 文件 / 164 测试）、`vite build` 通过；Go `build`/`vet` 通过，marketplace 全量测试除一次本地 mock 网络抖动外通过，重跑失败用例通过。
- 旧路径跳转已用生产构建预览验证：`/seller` → `/share`，`/seller/records` → `/console/records?view=sales`，`/admin/prices` → `/console/ops/pricing`，`/admin/channel-models` → `/console/ops/models?tab=channel-models`；`/ops-legacy` 是旧后端入口，不在 SPA 路由内。

## 第三方渠道上架：codely / clinepass（2026-10-26）

### 注册与协议
- codely、clinepass 以 `kind=third_party` 注册进 mp_channels（slug 9/10），协议指向本站网关反代：`https://llmjar.com/gw/codely/v1`、`https://llmjar.com/gw/clinepass/v1`（nginx `/gw/*` → 127.0.0.1:8792 / 3126）。
- 协议 URL 必须带 `/v1` 段：验真按 `base+"/models"`、`base+"/chat/completions"` 拼接（与 moonshot `/v1`、ark `/api/v3` 同规则）；漏掉 `/v1` 时 codely 网关把 `/models` 转给 dsh-bridge 返回 403→502。
- 两个渠道都开 `strip_v1_prefix`：买家请求的 `/v1` 前缀被去掉，中继最终请求 `base + /chat/completions`，不会出现 `/v1/v1`。
- 出网白名单通过 `/etc/llmjar.env` 的 `MP_EGRESS_DOMAINS` 显式固定（官方域名 + llmjar.com），验真不再依赖 registry TTL 刷新。

### 挂单与验真（snake 账号下）
- listing 7（codely，倍率 0.5）：glm-5.3→codely-core、deepseek-v4.1-flash→codely-flash，逐模型验真通过 → canary。
- listing 8（clinepass，倍率 0.5）：deepseek-v4.1-flash-1017→cline-pass/deepseek-v4.1-flash-1017，验真通过 → canary。
- 挂单向导开放第三方渠道分组（前端已部署），卖家粘贴网关 Key（codely 渠道 Key / clinepass proxyKey）即可上架。

### 端到端验收
- 用 e2ebuyer（10012）的临时 Key 分别调用 glm-5.3（codely）与 deepseek-v4.1-flash-1017（clinepass）：HTTP 200，mp_requests 记录成功，账本三向一致（buyer_debit = platform_fee + seller_credit，卖家收益 7 天后可提）。
- 公开模型广场 `/api/marketplace/square/models` 已列出三个模型及其渠道数；canary 挂单按 10% 灰度放量，24h 成功率 ≥98% 后由任务自动转 live。

## 卖家自定义第三方渠道（2026-10-26）

### 功能
- 挂单向导新增「自定义渠道」：卖家填任意 OpenAI 兼容上游地址（https、域名、可带 /v1 等路径）+ Key 即可上架，无需运营预先注册渠道。
- 平台自动开通私有渠道行（mp_channels，kind=third_party，slug `custom-<seller>-<hash>`），同一 (卖家, 地址) 幂等复用；每账号上限 10 个。
- 模型映射为身份映射：上游必须用与平台一致的模型名；探针把上游 /models 与平台目录取交集，只允许卖平台在售模型。
- 验真自动探测 `base/models` 与 `base/v1/models` 两种挂载形态，把归一化后的 base 和 `strip_v1_prefix` 写回池行与中继占位渠道行，买家请求路径与验真路径一致（修复 codely 同类 502 的通用化）。
- 每个模型仍逐个真实调用（max_tokens=1）验真，调不通的模型不会上架。

### 安全（§3.11 不变）
- 地址校验：https、域名（拒绝公网 IP 字面量/userinfo/query/fragment/.internal）；出网白名单经 registry 刷新动态纳入自定义域名，`ValidateEgressIP` 仍在拨号层拒绝环回/内网/CGNAT——自定义地址不可能成为 SSRF 入口。
- `MP_EGRESS_DOMAINS` 语义从「覆盖」改为「与池内域名合并」。
- 隔离：公开目录 `/marketplace/vendors` 永不返回 custom 渠道；新增 `GET /marketplace/seller/vendors`（登录态）= 公开渠道 + 本人 custom 渠道；CreateListing/探针校验 slug 所有权，猜不到也用不了别人的渠道。

### 验收
- Go：custom_channel_test.go 覆盖 URL 校验、幂等/上限、CreateListing、验真归一化（/v1 探测）、目录隔离、探针交集；全量 marketplace 测试通过。
- 前端：向导卡片 + URL 校验 + 提交 custom_base_url；vitest 30 文件 167 测试通过；顺带删除重构遗留的 /seller/listings 死页面（测试迁至 console）。
- 生产端到端：自定义渠道上游指向 llmjar 自身（嵌套市场调用），买家调用 HTTP 200，自成交排除正确防止回环（外层买家选测试号的自定义挂单，内层选 snake 的 codely 挂单），账本三向一致（312 = 22 + 290）；测试数据已清理。

## 大改造：视觉、广场、文档、记录、分享者、排行榜、通知（2026-10-26）

### 后端
- 广场指标（square_metrics.go）：从 mp_requests 聚合 1h/24h/7d 成功率、24h 平均延迟、TPS、缓存命中、最近成功时间；模型行与详情页每个渠道各一份，60 秒进程缓存；无样本返回 -1 / 0，前端隐藏而不是显示 0。
- mp_requests 新增 latency_ms（RelaySession 记录请求墙钟耗时），迁移自动加列。
- 巡检改为逐模型真实调用：/models 只查一次，listing 的每个模型各发一次 max_tokens=1 请求，结果写入 probe detail.model_results；全部模型不可用时才自动暂停（不再“只验证第一个模型”）。
- 排行榜（api_leaderboard.go）：模型榜 / 分享者榜（HMAC 别名，不返回 seller_id）/ 按天趋势，公开 + 60s 缓存。
- 通知中心（notifications.go）：mp_notifications 表、分页/未读数/已读；路由挂在 UserAuth 组；已接线自动暂停、下架/恢复、提现通过/拒绝/打款。
- 钱包流水扩展 earning/withdrawal/refund 与 CSV 导出；使用记录返回费用明细字段。

### 前端
- P0：三态状态点 StatusDot（可用绿 / 降级橙 / 离线灰，仅用于状态点）、能力标签、空列自动隐藏；设计令牌补 --color-ok。
- P2 广场：峰谷横幅；URL 筛选（计费类型、排序、只看官方、只看免费）；行 = Logo + 模型 + 能力标签 + 最低输入/输出价 + 比官方省 + 24h 成功率 + 延迟 + 渠道数 + 状态点 + 加入 Key；点击行原地展开四档价格对比、渠道列表（含成功率/延迟/最低价）、1h/24h/7d 可靠性、上下文与协议；删除与表格重复的厂商小卡片。
- P1 首页：Logo 墙、四步流程图、使用者/分享者对照卡、curl/Python/Node 接入示例、FAQ。
- P7 文档：八章（快速开始/文本/图像/向量/错误码/计费/客户端接入/分享者指南），三栏布局、大号 Base URL、可复制 curl、错误码按 400/401/402/429/503 排序。
- P4：使用记录费用明细弹窗；钱包「确认中」轮询（3s×40）、流水筛选与导出。
- P5：渠道健康卡（状态点/最近巡检/今日收益/成功率/延迟）、收益三栏（待结算/可提现/已提现）、开通四步流程条。
- P6：/leaderboard 排行榜页（模型榜、分享者榜、30 天趋势柱状图，24h/7d 切换）。
- P8：顶栏通知铃铛（未读数、下拉列表、单条/全部已读）。
- 清理：页脚占位文案置空（无内容整行不显示）；`/models/:id` 白屏的缓存策略与 chunk 重载此前已修复并保留。

### 验收
- Go：go build/vet 通过，marketplace 全量测试通过（含指标、巡检、排行榜、通知、钱包导出）。
- 前端：typecheck、build、vitest 37 文件 194 测试全通过。

### 修复：我的渠道健康卡（2026-10-26）
- 收益块在双列卡片里被元信息行挤到下一行、标签居中，读起来像坏掉：卡头改为左右两栏，今日收益固定在右上并右对齐。
- 「最近巡检 · 巡检」重复：标签统一改「最近检测」，类型后缀（巡检/验真）不再重复。
- 「延迟」之前显示的是探针 `/models` 往返（12–300 ms，且每次几乎不变），与真实调用差一个数量级：改为取该次探针里最慢的成功模型调用耗时（无 model_results 的旧巡检行才回退到往返值）；渠道详情的检测记录同样处理。
- 渠道详情「最近检测记录」的类型列直接显示英文 patrol/verify，改为中文。
- 健康卡每 60 秒自动刷新（此前打开页面后数值一直停在首次加载）。
- 前端新增 probe.test.ts / ListingHealthCard.test.tsx；typecheck、build、vitest 39 文件 200 测试通过；已部署并确认线上 chunk 含新文案。

---

## P0 止血：安全与计费漏洞修复（2026-10-26）

开发方式：主智能体监工、三个子智能体并行实现（入网/出网卫生、验真 fail-closed、计费封顶+分账），主智能体验收、整改并复跑全部门禁。

### 做了什么

**入网/出网卫生（Agent A）**：
- `custom_channel.go` URL 规范化：拒绝 dot-segment（`..`）、编码分隔符（`%2e`/`%2f`/`%5c`）、`//`、`;`；host 小写 + IDNA punycode；非 loopback 仅允许 443 端口或不写端口；loopback 例外改为 `MP_ALLOW_LOOPBACK_BASE_URL=1` 环境变量放行（默认拒绝）；截掉末尾 `/chat/completions`/`/messages`/`/responses`/`/models`；折叠重复 `/v1`；公共后缀（PSL）拒绝。
- `egress.go` 白名单两级化：卖家渠道 host 精确匹配（不再点后缀）；仅 live/canary listing 的 host 进入 relay 白名单；新增 `EgressVerifyHTTPClient`（SSRF 防护但不查白名单）供 probe/验证/巡检使用；所有 egress 客户端禁止跟随重定向（`CheckRedirect = http.ErrUseLastResponse`）。
- `api_seller.go` probe 去副作用：零 DB 写入（移除 `ensureCustomChannel` 调用）；加 `RequireActiveSeller` 门槛；per-seller（10 次/分）与 per-IP（30 次/分）双维度限流；余额响应只返回「足够/不足」布尔；同一 Key 指纹跨账号探测告警。
- `vendors.go` refreshVendorRegistry：只有 live/canary listing 的渠道 host 才进入 relay 白名单。

**验真 fail-closed（Agent B）**：
- `fingerprint.go` CompareFingerprint 改为 fail-closed：transport error / non-200 / missing usage / prompt tokens < 20 全部视为 FAIL（不再 unchecked=pass）；不匹配（超 5% 或 3 tokens 容差）明确 FAIL；删除 `http.DefaultClient` fallback（无注入客户端直接失败）。
- `verify.go` probeModelCall 严格化：HTTP 200 必须可解析为合法 chat completion（choices 非空、usage 非空、model 非空），否则该模型不可调用。
- `verify.go` VerifyListing：每个通过探活的模型都必须通过指纹比对；无官方 Key、官方请求失败、usage 缺失、prompt 太短、超容差全部记为失败；最终 `res.OK=false` 并给出具体失败原因。
- `listing.go` 状态机加固：PassVerification 要求最新 verify probe 为 OK；ResumeListing 由 paused→live 改为 paused→draft（强制重新验证）；TransitionListing 禁止非 canary 直接进入 live。
- `jobs.go` 巡检：客户端切换为 `EgressVerifyHTTPClient`；比对未完成/失败时立即 AutoPause（fail-closed）；已完成的不匹配保留 2 次连续计数策略。

**计费封顶 + 资金来源分账（Agent C）**：
- `record.go` SettleRelay 结算封顶：实际结算金额 = min(actual, preConsumed)；超出部分记录到 `mp_requests.capped_micro` 并写日志。
- `billing.go` settleInTx：移除「超额 drain 钱包」逻辑，改为防御性封顶。
- Schema 变更：`users.gift_quota`（赠送余额）；`mp_requests.gift_debit_micro` + `capped_micro`。
- 资金来源追踪：充值只加 paid（quota）；兑换码/邀请奖励加 gift（quota + gift_quota）；管理员手动调整默认加 gift。
- 消费判断：官方渠道（`mp_channels.kind == official`）可用 gift；卖家渠道只能用 paid（`quota - gift_quota`），不足时返回 402。
- 结算拆分：`gift_used = min(charged, gift_quota)`；`users.quota -= actual`；`users.gift_quota -= gift_used`；`mp_requests.gift_debit_micro = gift_used`。
- 退款：按原路退回（gift 部分回 gift_quota）。
- 提现保护：`AvailableBalance` 扣除 `gift_debit_micro > 0` 的 seller_credit（gift 产生的收入不可提现）。
- 钱包展示：返回 `balance_micro`、`gift_quota_micro`、`paid_quota_micro`。

### 取舍与整改记录

- **MP_PLATFORM_KEYS 完全未设置时不阻断验证**：避免没有官方凭据的部署无法上架；一旦变量已定义（包括空串、非法 JSON）则全部 fail-closed。
- **ResumeSellerListing 仍是 paused→live**：该路径被未授权的 API 测试固定，且函数没有 HTTP client/ctx，无法内联重验；已增加「最新 verify probe 失败则拒绝恢复」的下限检查。平台侧 ResumeListing 已改为强制重验。
- **官方渠道判定用 `kind == official`**：而非「channel 未被任何 mp_listings 关联」。原因：市场请求必然经由卖家 listing 选路，「无 listing 关联」永真不存在，会让 gift 完全不可用。
- **gift 不在冻结时锁定**：结算时读取实时 gift；并发超卖按平台损失处理，不会产生套现。
- **IPv6 额外拒绝 `fec0::/10`、`::/96`、`64:ff9b:1::/48`**：Go 仍将其视为 global unicast 但并非公网可路由目标。
- **自定义 URL probe 对非法 URL 直接 400**：在消耗限流/上游额度前快速拒绝。

### 测试结果

- `go build ./...` ✅
- `go test ./marketplace/... -count=1` ✅（50.046s）
- `go test ./model/... -count=1` ✅（13.104s）
- 基线有偶发 flake（`TestRelayIT_*` localhost dial timeout），重跑通过。

**数据库矩阵**：环境未设置 `MP_TEST_MYSQL_DSN` / `MP_TEST_POSTGRES_DSN`，只实际验证了 SQLite。新增 SQL 均为方言中立的列运算/条件 UPDATE/CASE/JOIN，未使用数据库特定语法。

### P0-1 待办：PRODUCTION.md 历史清理与凭据轮换

**现状**：`docs/marketplace/PRODUCTION.md` 历史版本（cbaa874b2、5eb42a8ee、84fadea66、c9fc80d0b）包含生产 IP、SSH 密钥文件名、root 登录方式、内部端口拓扑、凭据文件路径。无明文密码/密钥值。仓库在 GitHub 上是 PUBLIC。

**已做**：当前版本已脱敏（移除 IP、SSH 命令、内部拓扑细节）。

**待做**（需要用户确认后执行）：
1. 历史清理：
   ```bash
   # 备份
   git clone --mirror . ../new-api-backup
   
   # 从历史中移除 PRODUCTION.md（git-filter-repo 已安装）
   git filter-repo --path docs/marketplace/PRODUCTION.md --invert-paths
   
   # 重新提交脱敏版本
   git add docs/marketplace/PRODUCTION.md
   git commit -m "docs: 重新添加脱敏后的生产部署文档"
   
   # force-push（破坏性操作，会改变所有 commit hash）
   git push origin mp --force-with-lease
   ```
2. 凭据轮换清单：
   - SSH 密钥 `llmjar_prod_ed25519`：生成新密钥对，更新服务器 authorized_keys，删除旧密钥。
   - `MP_KEY_SECRET`：生成新值，更新 `/etc/llmjar.env`，重启服务。**注意**：旧值加密的上游 Key 将无法解密，需要卖家重新提交或提前迁移。
   - `SESSION_SECRET`：生成新值，更新 `/etc/llmjar.env`，重启服务（所有用户需重新登录）。
   - admin 密码：通过管理界面或数据库更新。
   - 网关凭据（`/opt/codely-bridge/accounts` 等）：轮换各网关的 API key。
3. 安全组复查：确认只放行 22、80、443；考虑限制 SSH 来源 IP。

### 发现但未处理的相邻问题

- `BillingSession` 结算/退款直接 `UPDATE users.quota`，不更新 Redis quota 缓存；开启 Redis 时缓存可能与库漂移（既有问题）。
- `model/subscription.go` 等少数直接写 `quota` 的路径未做 gift 夹紧。
- `GetSelfUserById` 未投影 `gift_quota`（钱包 API 已返回）。
- `mp_requests` 记录 API 未暴露 `gift_debit_micro` / `capped_micro`。
- `controller` 下两个既有测试失败与本次无关：`TestManageUserQuotaMiddlewareKeepsOneOperationPerRequest` 因 `ACCESS_TOKEN_LEGACY_RETIRED` 环境/日期问题 401；`TestDeleteRedemptionBatch` 的审计日志断言失败。

---

## P1 中继正确性（2026-10-27）

开发方式：主智能体监工、五个子智能体分组实现（请求改写+URL+适配器 / 选择器+错误分类 / 响应头白名单 / 计费口径+Responses绑定+重试超时 / 集成测试），主智能体验收、整改并复跑全部门禁。

### 做了什么

**组 1 — 直通模式改写请求体 + 按端点拼接 URL + anthropic_messages 交给 claude 适配器**：
- `relayhook.go` 新增 `rewritePassthroughJSON`：直通模式也改写请求体（model → 上游模型名、`stream_options.include_usage=true`、`max_tokens`/`max_output_tokens` 按余额截断、OpenAI 官方渠道强制 `store=false`、`user`/`metadata.user` 换 HMAC 假名）；改写失败拒绝请求（400/503）。
- `listing.go` 删除 `allIdentity` 渠道级开关，改为 per-model 直通决策（`ApplyRelayChannelKey` 按请求 model 覆盖 `PassThroughBodyEnabled`）。
- `relay/constant/relay_mode.go` 新增 `EndpointKind`（`openai_chat`/`openai_responses`/`anthropic_messages`）和 `BuildEndpointURL`（base + 协议固定路径，不再依赖 `RequestURLPath` 和 strip 开关）。
- `modelpool.go` 新增 `ChannelEndpointBases`（三种端点 base，回退旧 `openai`/`anthropic`）。
- 三个 adaptor（OpenAI/Claude/DeepSeek）的 `GetRequestURL` 改为按端点拼接固定路径。
- `relay/constant/relay_mode.go` 新增 `RelayModeClaude` 并映射 `/v1/messages`；`relay/claude_handler.go` 调用 `marketplace.ForceClaudeAdaptor` 强制 `info.ApiType = APITypeAnthropic`。
- `relay/channel/claude/adaptor.go` 设置 `anthropic-version`（buyer 值优先，默认 2023-06-01）；`anthropic-beta` 白名单过滤（1M context 与价目表联动：`mp_models.context_length >= 1,000,000` 才允许 `context-1m-2025-08-07`）。

**组 2 — 选择器按端点过滤 + 按厂商错误码分类**：
- `selector.go` `SelectInput` 新增 `EndpointKind`；`loadVerifiedChannels` 按 `ChannelEndpointBases.ServesEndpoint` 过滤；同价平局改用注入随机源的随机抽取（不再 ID 排序）。
- `relayhook.go` 新增 `endpointKindForPath`（chat/responses/messages）；`BeginDistribute`/`ReselectChannel` 带上 endpoint，换家不跨协议。
- `relayhook.go` 新增 `classifyRelayError`：结构化 code/type 优先于 HTTP 状态；四类分类（鉴权失效/余额耗尽/限流/内容审核或买家错误）；厂商错误码表（OpenAI `invalid_api_key`/`insufficient_quota`、Anthropic `authentication_error`/`permission_error`、智谱 `1113`、DeepSeek `insufficient_balance`）。
- `shouldAutoPauseOnError` 只对 auth/balance 返回 true；403 不再一律暂停（`permission_error` 不暂停，`invalid_api_key` 暂停）；content moderation/buyer error 不暂停。

**组 3 — 响应头白名单 + 响应体身份字段清理 + upstream model 记录**：
- `service/http.go` `ShouldCopyUpstreamHeader` 改为白名单（`Content-Type`/`Cache-Control`/`ETag`/`Last-Modified`/Codex headers），删除 `organization`/`x-ratelimit-*`/`set-cookie`/`server`/`via`。
- `responserewrite.go` 删除 `system_fingerprint`；保留 `id`（Responses API 的 `previous_response_id` 需要）。
- `models.go` `Request` 新增 `UpstreamModel` + `ModelFingerprintAnomaly`；`record.go` 写入。
- model 改写限制为精确匹配或纯日期后缀（`-2024-01-01`），其他记为指纹异常。

**组 4a — 按端点决定计费口径**：
- `record.go` `extractMarketplaceUsage` 改为端点和语义感知的调度器；三种协议各自的提取器（chat/responses/messages）。
- 缓存字段归一化：`cached_tokens`/`cache_read`/`cache_creation`/`prompt_cache_hit_tokens`。
- 端点感知的零输出失败规则。

**组 4b — Responses 状态绑定 + 重试与超时**：
- `models.go` 新增 `ResponseBinding` 表（`response_id` → channel+endpoint+key+backend_type，TTL 对齐上游保留期：Responses 30 天、Messages 1 小时）。
- `relayhook.go` `BeginDistribute` 解析 `previous_response_id`，命中绑定后走 `resumeBoundListing`（校验 listing 状态/模型/端点/key 指纹/backend 家族）；未命中、绑定暂停、key 变更均返回 503，不静默改派。
- thinking signature 只能改派到同类后端（`thinkingSignatureCompatible`）。
- 重试规则：`isTransientUpstreamError` 保留 408/504/524/5xx，新增 400+`channel_incompatible`/`model_not_supported`；`controller/relay.go` 重试循环检查 `c.Writer.Written()`，已写首包不再换家。
- 换家按差额调整冻结：`Reserve(newTotal)`（上涨）或 `RefundDelta(frozen-newTotal)`（下降），不再 refund-all + re-freeze。
- 超时按端点/模型：`RelayHeaderTimeoutForEndpoint`/`RelayFirstByteTimeoutForEndpoint`，推理类模型（o1/o3/o4、deepseek-r1、reasoning、-thinking）放宽到 120s/60s。
- 流式请求定期续租并发名额（`SlotManager.Renew`，30s 节流）。

**组 5 — 集成测试**：
- `relay_integration_test.go` 注册 `/v1/messages` 和 `/v1/responses` 路由；添加 Anthropic messages 和 OpenAI responses 的 mock upstream（SSE 流和非流式）。
- chat：别名改写、user/metadata 假名、store=false、缓存读计费。
- messages：非流式（缓存字段计费）、流式、thinking+signature、anthropic-version+beta 白名单、tool_use。
- responses：非流式、流式、previous_response_id 绑定、绑定 key 不可用 503、function_call。
- 缓存字段：三种格式都覆盖（cache_read/cache_write 分别按价目表计费）。

**流终止修复**（组 5 发现的真实 bug）：
- `relay/helper/stream_scanner.go` EOF 竞态：扫描循环结束后不再无条件 `SetEndReason(EOF)`；EOF 兜底延迟到 `cleanup()`（所有 goroutine 汇合后），仅在 `EndReason == None` 时才设置。
- `relay/channel/claude/relay-claude.go` Messages 流：`message_stop` 时 `SetEndReason(Done)`，不再依赖 `[DONE]`（真实 Anthropic 协议没有）。
- 修复前：完整 Responses/Messages 流可能被判为截断并全额退款；修复后：正常完成路径为 `done`，真截断仍为 `eof`。

### 取舍与整改记录

- **MP_PLATFORM_KEYS 完全未设置时不阻断验证**（P0 遗留）：避免没有官方凭据的部署无法上架。
- **官方渠道判定用 `kind == official`**（P0 遗留）：而非「channel 未被任何 mp_listings 关联」。
- **同价随机只作用于最终平局**（有效价、原始倍率、探针延迟全部相同）：延迟仍是硬排序键，避免把既有确定性延迟测试变成概率测试。
- **完全空的 protocols 行按「不限制」处理**：避免旧渠道静默失去全部流量。
- **403 仅凭状态不再暂停**：`permission_error`/`invalid_request_error` 且无鉴权关键词时不暂停；403 + `invalid_api_key` 仍暂停。
- **`previous_response_id` 必须命中绑定**：未命中（过期或来自市场外）也返回 503，不降级为普通选择。
- **绑定恢复校验 listing 仍 live/canary、仍服务该模型、端点一致、key 指纹未变**：任一不满足即返回固定文案 503。
- **带 `previous_response_id` 的请求只允许原地重试**：不允许换供应商。
- **thinking 签名的「同类后端」按协议家族判定**：`/v1/messages` → anthropic，其余 → openai。
- **差额冻结调整**：上涨走既有 `Reserve(target)`；下降走新增 `RefundDelta`。
- **超时改为请求级定时器**：共享 `http.Transport.ResponseHeaderTimeout` 无法按模型变化，故设为 0 并在 `firstByteTransport` 内按请求执行。
- **Key 级重试**：市场当前一个 listing 一个 key，无法真正「同渠道换 Key」；`keyRetries` 用于原地重试，`channelRetries` 用于换家，为未来多 Key 预留。
- **Responses 流 mock 增加 `[DONE]`**：真实 OpenAI Responses 协议没有该终止符，组 5 为消除 scanner 竞态临时添加；流终止修复后已移除。

### 测试结果

- `go build ./...` ✅
- `go test ./marketplace/... -count=1` ✅（90.359s）
- `go test ./relay/... -count=1` ✅（除两个既有 flake/问题外全绿）
- 基线 flake：`TestRelayIT_*` 偶发 localhost dial timeout；`TestUpstreamGetBody_HTTP2RetryAfterGracefulGoAway_PassThrough` 单独运行通过；`TestAdaptorMasksDialedHostsInDialFailure` 单独运行也失败（既有问题，与本次无关）。

**数据库矩阵**：只验证了 SQLite；MySQL/PostgreSQL 未实测（环境未设置 `MP_TEST_MYSQL_DSN` / `MP_TEST_POSTGRES_DSN`）。新增表 `mp_response_bindings` 为纯新增、无既有列变更；新增列均带非空默认值。

### 发现但未处理的相邻问题

- `ResponseBinding` 未按买家隔离（严格按方案字段）：持有不可猜测的 response id 的调用方会强制命中原 listing；如需防串用建议后续增加 `buyer_user_id`。
- 槽位续租只在有响应字节写出时触发；非流式上游若超过 10 分钟无任何写出，仍可能丢失槽位保护。
- 绑定依赖响应体中 `resp_`/`msg_` id 的可解析性；若上游改写响应封装或不返回该前缀，后续 `previous_response_id` 会被严格规则拒绝。
- 过期绑定采用查询时惰性删除（最简方案），未接入 `jobs.go` 巡检。
- Claude 流在 `message_stop` 后不会主动停止 scanner，只依赖上游断开；若上游保留连接，请求会等到 streaming timeout（既有行为）。
- `isMarketplaceRelayPath` 接受 `/v1/completions`，但 `endpointKindForPath` 对其返回空，因此 completions 请求不做协议过滤。
- `ChannelPoolAsVendor` 只投影 chat/legacy openai 与 messages/legacy anthropic，Responses 专用 base 在该投影中被丢弃（选择器不依赖它）。
- `finishAttempt` 仍按原始 `StatusCode == 429` 判断半开探针回收；若厂商用非 429 状态返回 `rate_limit_exceeded`，会记录熔断但走非 429 回收分支（当前无害，但语义不完全一致）。
- `ConvergeOutwardError` 会把 403 的内容/权限错误收敛成 503，与「内容审核原样返回」只对 400 成立。
- 运营配置的 `ShouldDisableByStatusCode` 对 marketplace listing 不再生效（按任务要求），运营侧行为会变化；`AutomaticDisableKeywords` 仍生效。

---

## P2–P5 完成记录（2026-10-27）

开发方式：主智能体监工、子智能体分组实现，主智能体验收、整改并复跑全部门禁。

### P2 认证池 + 新建渠道流程（commit 9b68d5ec1）

**认证池 schema + 匹配逻辑**：
- `mp_trust_pool` 表：host 精确匹配、host_pattern 正则、path_prefix、key_prefix、vendor_slug、kind（official/third_party/plan）、trust（trusted/watch/blocked）、endpoints、allowed_models、deny_key_prefixes、deny_paths、source、notes、expires_at。
- `MatchTrustPool`/`CheckTrustPool`：精确 host → 正则 → 最长路径前缀 → Key 前缀；blocked 拒绝、watch 降级、trusted 未过期、trusted 已过期降级、unlisted。
- 三条流程基础：trusted 免审核、watch/unlisted 进入 `pending_review`、blocked 拒绝。
- 种子数据：7 条官方渠道。

**运营审核流程**：
- 待审队列：`GET /marketplace/admin/listings/pending`（按 host 聚合）。
- 审核通过：`POST /marketplace/admin/listings/:id/approve`（pending_review → verifying → 异步验真）。
- 审核拒绝：`POST /marketplace/admin/listings/:id/reject`（pending_review → draft 或 banned）。
- 审核记录：写入 `mp_probes`（type=review）。
- 审核绕过修复：卖家触发验真时检查认证池状态，watch/unlisted → 403。

**前端 5 步向导**：
- 步骤 1（URL + Key）：多行 Key 粘贴、实时识别徽章（trust_pool）、常用地址列表。
- 步骤 2（模型）：表格（模型/接口/倍率/买家价预览）、批量设倍率。
- 步骤 3（限制）：渠道级限制、营业时段。
- 步骤 4（高级，默认折叠）：Key 策略、亲和开关、请求头（仅 unlisted）、手动补充端点。
- 步骤 5（验真）：按 Key × 模型 × 端点逐项显示、通过的先上架、失败的保留草稿。

### P3a/P3b 拆表扩展 + 镜像更新（commit 8539e649b + ca03a3b9f）

**P3a 扩展阶段**（新表 + 回填 + 双写，旧表权威，不切换读路径）：
- 新增 5 张表：`mp_seller_channels`、`mp_channel_endpoints`、`mp_channel_keys`、`mp_seller_channel_models`（避免与现有 `mp_channel_models` 冲突）、`mp_multiplier_changes`。
- `mp_requests`/`mp_ledger` 新增字段：channel_id、key_id、endpoint、model_multiplier_milli、converted。
- 回填：分批（100/批）、幂等、每条 listing 单独事务。
- 双写：CreateListing 同时写旧表和新表。
- PostgreSQL 序列对齐。

**P3b 镜像更新**：
- `MirrorListingUpdate`：从 `mp_listings` 读取最新数据，同步到四张影子表。
- `MirrorListingDelete`：软删 key、禁用模型、channel 置 deleted。
- `CheckSellerChannelConsistency`：一致性检查。
- 所有写路径同步：UpdateMultiplier、ReplaceKey、状态转换、验真模型缩减、canary promotion、patrol auto-pause、plan suspend/resume、admin approve/reject/ban/unban。
- 镜像失败只记日志，不阻断主流程；镜像自愈。

### P4 多 Key、亲和、限流

**P4-A 亲和 + 买家优先检查**（commit 8539e649b）：
- `AffinityBinding` 表：affinity_key + endpoint 复合唯一索引。
- 亲和提取：metadata.user_id → prompt_cache_key → X-Session-Id → system 提示词哈希（仅在 cache_control 或 prompt ≥1024 tokens 时启用）。
- 亲和键：HMAC(secret, buyer_id ‖ source ‖ value)，按买家隔离。
- TTL 1 小时滑动 + 24 小时绝对上限；命中后照样跑完整过滤；并发满改派但不改写已有绑定。
- 买家侧优先检查：余额 ≤0 直接 402（在选择之前）。

**P4-B 简化版多 Key（listing 分组）+ 逐模型倍率 + 渠道级聚合限制**（commit aecaac3ab）：
- `mp_listing_groups` 表：seller+vendor 唯一，key_strategy（weighted_round_robin/primary_backup）、affinity_enabled、渠道级限制（并发、RPM、日上限、累计上限）。
- `mp_listing_models` 表：逐模型倍率。
- `Listing` 新增 GroupID、Weight 字段。
- CreateListing 建/入组（同 seller+vendor 复用分组），20 Key 上限。
- 选择器组内选择：加权轮询（默认）或主备（按创建顺序）。
- 渠道级聚合限制：组级并发、RPM、日上限、累计上限（进程内状态 + ledger 聚合）。
- 逐模型倍率：QuoteInput.ModelMultiplierMilli；billing 从 `mp_listing_models` 读取；record 记录实际倍率。
- 卖家 API：PUT /marketplace/seller/listings/:id/models/:model/multiplier。
- 前端：创建时分组提示、详情页逐模型倍率编辑。

### P5-A 运营与可观测（commit 447506c64）

**认证池管理**：
- `mp_trust_pool_audit` 表（只追加审计日志）。
- 认证池 CRUD API + 治理守卫（official 只能种子、trusted 必须有 expires_at、blocked 必须有 notes）。
- 前端认证池管理页（/console/ops/trust-pool）。

**待审队列 + request_id 全链路**：
- 待审队列按 host 聚合（后端 + 前端）。
- `GET /marketplace/admin/requests/:request_id`：request + retry_chain + ledger + probes。
- 前端全链路页（/console/ops/trace）。

**派生指标**：
- `mp_ops_metrics` 表。
- 槽位占用和续租失败计数。
- 预占与实际花费的偏差（聚合 capped_micro）。
- 断流率、503 原因、指纹异常、订阅信号聚合（每小时定时任务）。
- 前端指标页（/console/ops/metrics）。

### P5-B 双人确认 + 排行榜防刷（commit 1249766d1）

**双人确认**：
- `mp_trust_pool_approvals` 表：认证池变更进入审批队列。
- create/update/delete 全部进入审批队列，不直接生效。
- approve/reject，防自审（提交人不能审批自己的变更）。
- 审批通过时应用提交时的 after 快照。
- 前端待审批 tab、自审禁用。

**排行榜防刷**：
- 按「互不关联的付费买家数」（按 buyer_id 去重）和结算金额排序。
- 单个买家对单个卖家的贡献上限 10%。
- 最低 token 门槛 1000 tokens。

### P5-C 独立 RBAC + 预占强制释放 + 风控图谱（commit 6bd7f5a46）

**独立 RBAC**：
- `trust_pool` 资源（read/list/create/update/delete/approve）。
- 认证池路由从 RootAuth 改为 AdminAuth + RequirePermission。
- admin 基线为空（需 per-user 授权），root 隐式全权限。

**活跃会话注册表 + 预占强制释放**：
- `SessionRegistry`：记录所有活跃 BillingSession（request_id、listing_id、buyer_id、冻结金额）。
- `GET /marketplace/admin/sessions`：列出活跃会话。
- `POST /marketplace/admin/sessions/force-release`：强制释放（回滚冻结、释放槽位、注销会话、写审计）。
- 通过 BillingSession.Refund 回滚（幂等），避免二次退款。

**风控图谱简化版**：
- `FindRelatedUsers`：同 IP（audit_logs）+ 同收款账户（解密比较）关联。
- `CheckWithdrawalEligibility`：提现要求实名 + 无同 IP 关联账户（fail-closed）。
- `GET /marketplace/admin/risk/related`：查询关联用户。
- 前端风控页（/console/ops/risk）。

### 测试结果

- `go build ./...` ✅
- `go test -p 1 ./marketplace/... ./model/... ./relay/... ./service/authz/... -count=1`：
  - marketplace ✅（120s）
  - model ✅（24s）
  - relay/channel/* 大部分 ✅
  - 3 个既有 flake/问题：`TestDeepSeekToolsHelper`（单独通过）、`TestUpstreamGetBody_HTTP2RetryAfterGracefulGoAway_PassThrough`（单独通过）、`TestAdaptorMasksDialedHostsInDialFailure`（既有问题，与本次无关）
- 前端 site/：typecheck ✅、228 tests ✅、build ✅
- 前端 web/：197/200 文件通过（3 个 worker 崩溃为 Windows 环境问题；单文件单独运行通过）

**数据库矩阵**：只验证了 SQLite；MySQL/PostgreSQL 未实测（环境未设置 `MP_TEST_MYSQL_DSN` / `MP_TEST_POSTGRES_DSN`）。新增表/列均为方言中立（GORM 通用类型、复合唯一索引、OnConflict）。

### 已知限制

- P3 完整切换（读路径切换到新表）未执行：影子表已同步（P3b），但 selector/relay 仍读旧表 `mp_listings`。切换需要：灰度读、双写、排空、回滚预案。
- P4 多 Key 为简化版（listing 分组）：一个 listing = 一个 Key，同 seller+vendor 的多个 listing 归组共享渠道级限制。真正的「一个渠道 20 个 Key」需要 P3 切换 + `mp_channel_keys` 读路径。
- P5 风控图谱为简化版（IP + 收款账户关联）：设备/手机号关联需要新数据源。
- 组级限制/槽位/亲和等进程内状态多节点需迁移到 Redis。
- 排行榜防刷的「互不关联」简化为按 buyer_id 去重，真正的关联图谱剔除需要风控图谱数据。

---

## ShareLLM 全量对齐 · 第一批（2026-12-19，分支 feature/sharellm-parity）

分支从 `881beceef` 创建，未部署生产。参照 2026-12-18 ShareLLM 公开站点/公开 API 盘点后，先交付以下批次：

### 渠道管理恢复大改前版本
- `/console/ops/channels` 恢复为 `9d655ede9` 大改前的 legacy 桥接页（`site/src/app/routes/console/ops/channels.tsx`），重新挂载 `site/src/legacy/features/channels` 的完整渠道管理（多 Key、Codex 用量/重置、批量标签/启停、复制、抓取模型、余额查询、上游更新检测、高级参数编辑等），保留旧测试。
- 恢复 `styles.css` 中三份 legacy 样式导入，使 shadcn 变体与表格变量生效；typecheck、渠道页测试与整站 build 均通过。

### 模型能力标签（task-1）
- `capabilities` 统一封闭枚举：`text/reasoning/vision/video/audio/tools/search/image/embedding/rerank/cache`；兼容旧别名（chat/function_calling/web_search/caching/embeddings）并规范化去重。
- 管理端模型池保存严格校验，非法值 400；公开 `/marketplace/square/models`、模型详情、`/marketplace/plaza/models` 与养端模型池均返回 `[]string`（缺省 `[]`）。
- 20 个种子模型按厂商公开文档补齐能力；启动时仅将仍等于旧种子集合的行升级，管理员改过的行保持不动（幂等）。
- 测试：`TestModelPoolCapabilitiesSeedAndLegacyUpgrade`、`TestAdminPoolModelCapabilitiesValidation`、`TestApiSquareReturnsModelCapabilities` 等。

### 邀请人终身 3% 充值返利（task-2）
- 新表 `aff_rebates`（`trade_no` 唯一索引）记录每笔到账订单；7 条真实充值到账事务（Epay/Alipay/Stripe/Creem/Waffo/Waffo Pancake/管理员补 pending 单）在 `creditTopUpQuota` 成功后、同一事务内返利；兑换码、赠送、订阅、手动调额不返利。
- 默认 `InviteRebatePercent=3`（0 关闭，支付合规未确认时按 0 处理），返利 `floor(baseQuota × percent / 100)` 记入邀请人 `aff_quota` 与 `aff_history`；重复/并发回调由订单锁 + 唯一索引幂等；审计日志不含敏感信息。
- 新接口 `GET /api/user/aff/invitees`（脱敏 alias/注册时间/状态/充值统计，分页 `p`/`page_size`）与 `GET /api/user/aff/bonus`（返利比例/汇总/记录），挂 UserAuth + `wallet:read` scope。
- 三方言已验证：SQLite、MySQL 8.0.46、PostgreSQL 16.16 专项测试与迁移幂等均通过（容器已清理）。

### 订阅套餐与 2FA 前端（task-3）
- 钱包页新增订阅区：读取 `/api/subscription/plans|self`，展示当前订阅/额度进度/计费偏好，支持余额购买（`POST /api/subscription/balance/pay`）与偏好保存（`PUT /api/subscription/self/preference`），完整加载/失败/空态。
- 账号页新增 2FA 卡片：`/api/user/2fa/status`、密码 proof 后 `setup/enable`、动态码或备份码 `disable`、`backup_codes` 重新生成，应用轮换后的 access bundle；敏感值仅留在弹窗内存。
- 新增依赖 `uqr`（自绘内联 SVG 二维码，无 `dangerouslySetInnerHTML`）；新增 30 例测试，site 全量 85 文件 / 464 测试通过。

### USDT 提现收款账户（task-5）
- 分享者收款账户支持 `payout_channel="usdt"` + `payout_network`（`trc20`/`erc20`）+ 地址格式校验与归一化（TRC20 Base58 34 位 T 开头，ERC20 `0x`+40 hex 小写）；旧 alipay/wechat JSON 与旧明文 alipay 兼容。
- 加密存储 JSON 增加 `network`，普通接口仅返回 `payout_channel`/`payout_network`/`payout_account_masked`；管理员提现列表返回完整账户与 `payout_network`。不改金额门槛与审批流程。
- 测试：`TestSellerOnboardingUSDT`、`TestPayoutAccountLegacyAndUSDTCompatibility`。

### 分享者调用方拉黑（task-4）
- 新表 `mp_listing_caller_blocks`（listing_id+seller_id+buyer_code，唯一 listing_id+buyer_code），卖家 API：`GET/POST /api/marketplace/seller/listings/:id/caller-blocks`、`DELETE .../:code`，校验 8 位十六进制匿名代号；非本人挂单 404，写操作要求 active seller。
- 选路时按 `AnonBuyerCode(sellerID, buyerID)` 匹配并跳过被拉黑挂单；换家/重试同样生效；无 buyer 身份或未配置 secret 时禁用过滤。
- 测试：`TestSellerCallerBlocksAPI`、`TestSelectSkipsCallerBlockedListing`。

### 第一批门禁
- `go build ./...` ✅；`go vet ./marketplace/... ./model/... ./controller/... ./router/... ./middleware/... ./common/...` ✅。
- `go test ./marketplace/... -count=1` ✅（92.9s）；`go test ./model ...` / `controller` 邀请专项 / `router` 路由规则 / `middleware` 路由规则 ✅。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（464 tests）。

---

## ShareLLM 全量对齐 · 第二批（2026-12-19）

### 市场网关支持 Embeddings 与 Rerank（task-7）
- `relay/constant` 新增 `EndpointOpenAIEmbeddings` / `EndpointOpenAIRerank` 与固定路径 `/v1/embeddings`、`/v1/rerank`；`ChannelEndpointBases` 新增可选 `openai_embeddings`/`openai_rerank` 字段并回退到 OpenAI chat base；能力枚举与种子未动。
- `marketplace/relayhook.go`：接收 `/v1/embeddings`、`/v1/rerank` 选路；input-only 端点预冻结仅估输入（输出 0、无工具 cap、不注入 max_tokens/stream/store 字段）；响应 ID 扫描仅保留 Responses/Messages。
- `marketplace/record.go`：embeddings 取 `prompt_tokens → total_tokens → input_tokens` 仅按输入计费；rerank 取 `total_tokens → prompt_tokens → input_tokens`；`usage==nil` 或输入估算为 0 仍判失败退款；`zeroOutputFails` 对 input-only 端点不再因 0 输出误杀。
- `relay/channel/openai/adaptor.go` 固定路径 MP-HOOK；`relay/channel/openai/relay-openai.go` embeddings 无 usage 时沿用估算并标记 `BillingUsage.Estimated`；`relay/common_handler/rerank.go` 修复 `PromptTokens = TotalTokens` 覆盖真实 prompt_tokens 的问题（仅在 TotalTokens>0 且 PromptTokens==0 回填），并仅对 marketplace 无 usage 响应估算回填。
- 集成测试（mock 上游 + 真实中间链 + 资金对平）：`TestRelayIT_EmbeddingsNonStream`、`TestRelayIT_EmbeddingsMissingUsageEstimated`、`TestRelayIT_EmbeddingsSwitchListingOn500`、`TestRelayIT_RerankNonStream`、`TestRelayIT_RerankPromptTokensOnly`、`TestRelayIT_RerankNoUsageEstimated`、`TestRelayIT_RerankFailureRefunds`。
- 限制：DeepSeek 适配器不提供 embeddings/rerank，仅 OpenAI 适配器渠道或自定义渠道可用；未新增官方模型价目（由运营后台配置）。

### 前端第二批（task-6）
- `/playground`：登录保护、官方在售模型选择（排除仅 embedding/rerank 模型）、多轮对话（非流式 `/pg/chat/completions`）、清空/新会话、错误与空态、余额计费说明；顶部导航/命令面板/控制台侧栏入口。
- `/console/referrals`：接入 `/user/aff/invitees` 与 `/user/aff/bonus`，展示返利比例、待领取/累计、邀请列表（脱敏 alias）与返利记录分页；保留链接/复制/划转。
- 能力标签：11 个 canonical 标签的中文映射与筛选；服务端 `capabilities` 优先，缺失时回退启发式；模型卡片/表格/详情/对比使用真实标签。
- USDT 收款 UI：提现页收款账户支持 微信/支付宝/USDT（网络下拉、地址本地校验、脱敏展示）；提现弹窗与运营审批页显示 USDT 网络；`admin/api.ts` 映射 `payout_network`。
- 新增 26 例测试；site 全量 91 文件 / 506 测试通过。

### 风控关联修正
- `marketplace/risk.go`：提现风控的同收款账户关联改为按收款目的地（渠道 + 网络 + 账号；微信按账号或收款码）比较，忽略姓名/二维码等展示字段；旧明文支付宝与结构化支付宝 JSON 可互相匹配，同一 USDT 地址不同姓名仍关联；新增测试覆盖。

### 第二批门禁
- `go build ./...` ✅；`go vet ./marketplace/... ./relay/constant/... ./relay/channel/openai/... ./relay/common_handler/...` ✅。
- `go test ./marketplace/... -count=1` ✅（94.4s）；`go test ./relay/... -count=1` ✅。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（506 tests）。

---

## ShareLLM 全量对齐 · 第三批（2026-12-19）

### 市场渠道评价与信誉（task-9）
- 新表 `mp_listing_reviews`（`listing_id + buyer_user_id` 唯一，`Images` TEXT JSON；`migrate.go` 注册，三方言通用字段）。
- 评价资格：买家必须在该 listing 有至少一条成功请求（`mp_requests.status='success'`）；rating 1..5、content ≤1000 字符、images ≤3 且仅 https URL；重复 POST 幂等 upsert，保留管理员已设 hidden 状态与 created_at。
- 新接口：
  - 公开 `GET /api/marketplace/square/models/:model/reviews?listing_id=&p=&page_size=`（仅 visible，buyer 仅 seller 维度匿名代号 + 匿名买家）。
  - UserAuth：`POST /api/marketplace/reviews`、`GET /api/marketplace/reviews/mine`、`GET /api/marketplace/seller/listings/:id/reviews`（非本人 404）。
  - AdminAuth：`GET /api/marketplace/admin/reviews`、`POST .../:id/hide|show`。
  - `/square/models` 与详情新增 `rating_avg`（两位小数）/`rating_count`，detail 的 `channels[]` 同步；仅统计 visible。
- 隐私：响应不含 buyer_user_id/邮箱；无 secret 时公开/卖家/admin 列表 500，不回落真实 id。
- 测试：`api_reviews_test.go` 8 例（资格、校验、幂等、隐私、分页、聚合、admin、缺 secret）；SQLite 全量、PostgreSQL 目标集通过；新表在真实 MySQL 8.0.46 单独验证建表/唯一索引/upsert/聚合通过。
- 评价表单发现接口：`GET /api/marketplace/reviews/eligible` 返回当前买家有成功请求的 listing（`listing_id/model/vendor/label/success_count/reviewed/review_status`），供前端提交评价时取得被广场隐藏的 listing_id。
- 当时发现的既有阻塞：MySQL 全量 `Migrate` 因 31 个 `TEXT ... DEFAULT ''` 列报 `Error 1101`；已由下方 task-10 修复并在 MySQL 8.0.46 / PostgreSQL 16.16 目标矩阵复验。

### 运营后台订阅管理 + 拉黑 UI + LinuxDO 登录（task-8）
- 新增 `/console/ops/subscriptions`（root）：套餐列表、创建/编辑（校验表单）、启停切换、查询用户订阅并绑定/失效/删除；导航加 root-only 入口。
- 挂单编辑抽屉新增第 8 区块「调用方拉黑」：列表/添加/删除匿名买家代号，前端校验 8 位 hex、note ≤255、确认弹窗；复用共享 `ConfirmDialog`（从 admin 提升到 `@/ui`）。
- 登录/注册新增 LinuxDO 按钮：启用时显示；`POST /oauth/state` 获取 flow_token → `connect.linux.do/oauth2/authorize`，回调复用 `/oauth/$provider`；未配置时禁用说明。
- 新增/扩展测试：订阅页 9、套餐表单 9、用户订阅抽屉 6、拉黑 7、LinuxDO 5 等；site 全量 97 文件 / 547 测试通过。

### 其他
- `/api/status` 补充 `email_domain_restriction_enabled`、`email_alias_restriction_enabled`、`email_domain_whitelist`（站点注册/登录策略消费准备）。

### MySQL TEXT 默认值迁移修复（task-10）
- 移除 31 个 TEXT 列上的 `default:''`（`models.go` 21、`modelpool.go` 9、`webhook.go` 1），保留 `type:text;not null`；varchar 列默认值、表结构与业务语义未改。MySQL 8 不再报 `Error 1101`。
- 写入路径复核：受影响表无 raw INSERT / OnConflict 省略这些列的路径；GORM `Create`/`Save`、种子、迁移回填与测试夹具均写入显式空串而不是依赖数据库默认值。
- `migrate.go` 抽出 `marketplaceModels`；`Migrate` 与 `MigrateModelChannelPool` 在 AutoMigrate 后清理 PostgreSQL 升级库遗留的 `DEFAULT ''`（SQLite 由 AutoMigrate 重建表移除、MySQL 本就不能创建；其余方言 no-op），使升级库与全新库一致并避免每次启动重复无操作 ALTER。
- 新增迁移测试：`TestMigrateTextColumnsHaveNoDefault`（31 列无默认值且 NOT NULL、raw INSERT 省略列失败）、`TestMigrateRerunPreservesTextRowsAndUniqueIndexes`（已有行/唯一索引保留）、`TestMigrateUpgradeFromLegacyTextDefaults`（SQLite 全量旧 DDL 模拟 31 列默认值、PostgreSQL 全量 `SET DEFAULT ''` 模拟；MySQL 无法创建旧默认故跳过升级模拟）。
- 验证：SQLite 本地 `go test ./marketplace/... -count=1` ✅；MySQL 8.0.46 与 PostgreSQL 16.16 临时容器经 `MP_TEST_MYSQL_DSN` / `MP_TEST_POSTGRES_DSN` 运行迁移/种子/评价/池与写入路径目标集 ✅；`go build ./...`、`go vet ./marketplace/...` ✅。

### 第三批门禁
- `go build ./...` ✅；`go vet ./marketplace/... ./router/... ./middleware/... ./controller/...` ✅。
- `go test ./marketplace/... -count=1` ✅（94.4s）；`go test ./router/... ./middleware/... -count=1` ✅；`go test ./controller -run TestGetStatusAdvertisesDefaultDashboard` ✅。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（547 tests）。

---

## ShareLLM 全量对齐 · 第四批（2026-12-19）

### 渠道评价前端（task-11）
- 模型详情 `/models/$id`：评分徽章（count>0 才显示）、渠道表评分列、公开评价列表分页（匿名买家代号、评分、内容、https 图片外链、加载/空/错误）。
- 模型列表卡片：count>0 显示评分徽章。
- 买家 `/console/reviews`（控制台「使用」组）：可评价渠道（`GET /reviews/eligible`：模型、渠道备注/vendor、成功次数、是否已评/已隐藏）+ 我的评价分页；评价抽屉/弹窗（1–5 星、内容 ≤1000 字、最多 3 个 https 图片、幂等更新、toast 与加载/错误）。
- 卖家挂单编辑抽屉新增只读「渠道评价」区块（`GET /seller/listings/:id/reviews`，买家代号/评分/内容/可见隐藏状态/分页）。
- 运营 `/console/ops/reviews`（root-only）：状态筛选（全部/可见/已隐藏）、分页、隐藏/恢复（`POST /admin/reviews/:id/hide|show`）、失败中文提示。
- 新增 41 例评价测试；site 全量 105 文件 / 588 测试通过；typecheck/build 通过。

### 其他后端
- 新增 `GET /api/marketplace/reviews/eligible`：返回当前买家有成功请求的 listing（供评价表单拿到广场隐藏的 listing_id）。
- MySQL TEXT 默认值修复（task-10）完成并三方言目标矩阵复验，详见上方条目。

### 第四批门禁
- `go build ./...` ✅；`go test ./marketplace/ -run 'TestEligibleReviewListings|TestReview|TestMigrate' -count=1` ✅；全量 SQLite 与三方言目标矩阵由 task-10 复验。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（588 tests）。

---

## ShareLLM 全量对齐 · 第五批（2026-12-19）

### 市场网关支持 Gemini generateContent（task-12）
- 新增 `EndpointGeminiGenerateContent`；识别 `POST /v1beta/models/{model}:generateContent` 与 `:streamGenerateContent`（含 `/v1/models/{model}:...` 兼容路径），通过现有 OpenAI 适配器的 Gemini→chat 转换服务；仅 `adaptor=openai` 且非 WorkBuddy 的渠道参与 Gemini 选路，DeepSeek/WorkBuddy 等不支持的适配器被排除（503），未伪造直连。
- `relay/gemini_handler.go`：市场请求强制走适配器转换，禁止把 Gemini body 直通到 chat 端点；OpenAI 官方渠道转换后补 `store:false`。`middleware/distributor.go` 将 pool alias 归一后的标准模型名写入 `original_model`，使渠道 `model_mapping` 按标准名映射上游模型。
- 计费：预冻结用现有 token 估算与 `generationConfig.maxOutputTokens` 回写；按上游实际 usage 输入/输出/缓存 token 计费，输出为 0/usage 缺失按失败退款；Gemini hosted tools（googleSearch/execution）不转发且不计 Search/Fetch；inline batch `requests` 在冻结前 400 拒绝。
- 测试：非流式/流式成功、官方渠道强制转换与 store:false、模型别名→上游映射、500 换家、失败退款、零输出失败、非 OpenAI adaptor 拒绝、batch 400、账本三方对平、key 不回显；`go test ./marketplace/... ./relay/... ./middleware/... ./controller/... -count=1` 全通过，`make fmt-check lint`、`make verify` 通过。
- 遗留：响应侧无法从 Gemini DTO 观察上游模型名（`upstream_model` 通常为空）；Gemini 错误仍按市场统一 OpenAI envelope；仅支持转换型渠道。

### 钱包多支付网关（task-14）
- 钱包充值页按 `topup/info` 的 `pay_methods` + enable 字段动态支持：支付宝直连、epay 类、Stripe、Creem、Waffo、Waffo Pancake；保留原支付宝/epay 流程。
- 各网关请求/响应已按后端源码接入：Stripe（`/stripe/amount` + `/stripe/pay` → `data.pay_link`，无 trade_no）、Creem（`creem_products` 选择 + `/creem/pay` → `data.checkout_url`/`order_id`）、Waffo（`/waffo/amount` + `/waffo/pay`、渠道选择 → `data.payment_url`/`order_id`）、Waffo Pancake（`/waffo-pancake/amount` + `/waffo-pancake/pay` → `data.checkout_url`/`order_id`）。
- 拆分 `RechargePanel` / `TopupReturnWatcher` / `topup.ts`；新增 `/wallet` 兼容回跳路由与 `/usage-logs` 回跳标记；跳转 URL 仅允许 http(s)，统一错误本地化与各网关最小金额/Stripe 上限校验；`mp:last-topup` 回跳轮询复用。
- 新增 66 例测试；site 全量 109 文件 / 660 测试通过，typecheck/build 通过。

### 文档（task-13）
- `/docs` 新增 `rerank`、`playground` 章节，TOC 与搜索索引同步；`embeddings` 更新为市场已支持、按输入 token 计费；quickstart/text 补充多协议卡片（Chat/Responses/Messages/Embeddings/Rerank）；docs 测试 9/9。
- 当时 Gemini 尚未落盘未写入文档，留待后续补齐。

### 第五批门禁
- `go build ./...` ✅；`go vet ./marketplace/... ./relay/... ./middleware/... ./controller/...` ✅；`go test ./marketplace/... ./relay/... ./middleware/... ./controller/... -count=1` ✅；`make fmt-check lint`、`make verify` ✅。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（660 tests）。

---

## ShareLLM 全量对齐 · 第六批（2026-12-19）

### 验真/巡检/探活适配 Embedding 与 Rerank（task-16）
- 按模型池 capabilities 分类（优先 embedding > rerank > text；标准名/别名解析；无法解析或无适配器能力 fail-closed，不假通过），所有入口统一能力感知探针：
  - chat：沿用 `chat/completions` max_tokens=1；
  - embedding：`/v1/embeddings` 最小 input，校验 2xx、data[].embedding 非空、usage 可读；
  - rerank：`/v1/rerank` 最小 query+documents，校验 2xx、results 非空、usage 可读。
- 指纹抽检：embedding/rerank 改用官方与候选同一输入比较 usage 输入 token（沿用 5%/≤3 容差、官方≥20 token 门槛）+ 响应形状（向量维度/data 数、rerank 结果数/index+score 结构；不比较 top-1 顺序）；缺 usage/结构非法/失败 fail-closed。
- 覆盖入口：`VerifyListing`、巡检 `jobs`、relay 触发的 `model_health` 探活/恢复、卖家上架后新增模型探活、自定义上游 dry-run ping、`POST /seller/listings/probe` dry-run。
- 测试：验真/指纹/巡检/model_health/seller 新增模型/custom ping/seller probe 的 embedding/rerank 用例；`go test ./marketplace/... -count=1`（94s）、`go build ./...`、`go vet`、`staticcheck` 通过。
- 注意：capabilities 为空的存量/新建模型不再默认走 chat 探针，需运营补 `text`（或对应 embedding/rerank）；WorkBuddy 仅 chat（embedding/rerank 明确失败）；embedding/rerank 官方指纹无 30 分钟缓存（每次最小调用）。

### 文档与能力编辑收尾（task-15）
- `/docs` quickstart 多协议卡片加入 Gemini generateContent（`:streamGenerateContent`、仅 OpenAI 适配器渠道、按实际 usage 输入/输出 token、hosted tools 不转发不计费、错误为 OpenAI envelope）；搜索索引与测试同步（docs 12 例）。
- 运营模型池 `/console/ops/models`：列表新增能力中文芯片列；新建/编辑抽屉增加 11 个 canonical 能力复选（编辑载入、提交规范化数组、全不选 `[]`、未改动不误覆盖），错误映射补齐；新增 13 例测试。
- site 全量 109 文件 / 668 测试通过；typecheck、build 通过。

### 第六批门禁
- `go build ./...` ✅；`go vet ./marketplace/...` ✅；`go test ./marketplace/ -run 'TestVerify|TestPatrol|TestFingerprint|TestModelHealth|TestCustomChannel|TestSellerModel' -count=1` ✅（全量 marketplace 由 task-16 跑通 93.99s）。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（668 tests）。

---

## ShareLLM 全量对齐 · 第七批（2026-12-19）

### 可售 Embedding 模型种子（task-17）
- 模型池新增 `text-embedding-v4`、`text-embedding-v3`（origin_vendor=`aliyun-bailian`，context 8192，capabilities=`["embedding"]`，标准名上游映射，active）。
- 价目表新增 `aliyun-bailian` 两条 TierFlat/Version 1：InputMicroPerMTok=500,000（¥0.5/百万输入 tokens），Output/CacheRead/CacheWrite=0，EffectiveAt 2026-10-01；来源：阿里云百炼 text-embedding 同步 API 价格页（每千输入 token ¥0.0005，单行 8192 token）。
- `SeedModelChannelPool` 改为逐行“缺失则插入、已有则跳过”，已有库重启补齐新模型/渠道/资格（不覆盖管理员改动）；`poolChannelModelSeeds` 增加两条唯一资格行（Verified、系数 1000）。
- 种子与价目幂等；新增测试覆盖已有库补齐、管理员改动不覆盖、embedding 报价（1M 输入=500,000 微元，输出/缓存为 0）；SQLite 全量 + MySQL 8.0.46 / PostgreSQL 16.16 目标集通过。
- 备注：删除种子行后重启会补回（与既有 SeedPrices/SeedTrustPool 语义一致）；PROGRESS 历史“20 个模型”旧数字，实际种子 22。

### 订阅套餐外部支付网关（task-18）
- 钱包订阅套餐购买弹窗支持：余额支付、epay 类、Stripe、Creem、Waffo Pancake；网关按 `topup/info` enable 字段 + 套餐自身商品引用（`stripe_price_id`/`creem_product_id`/`waffo_pancake_product_id`）动态显示，未配置隐藏。
- 按后端实际字段接入：epay `{plan_id,payment_method}` 原始返回 `{message,data,url}` 表单提交；Stripe `{plan_id}` → `data.pay_link`；Creem `{plan_id}` → `data.checkout_url`/`order_id`；Waffo Pancake `{plan_id}` → `data.checkout_url`/`order_id`；跳转 URL 仅允许 http(s)。
- 新增 `mp:last-subscription` 标记与 `SubscriptionReturnWatcher`：epay/Creem/Waffo Pancake 按订单号轮询充值订单完成态，Stripe 按 `/subscription/self` 基线检测新订阅；与充值回跳标记互不干扰；回跳经 `/wallet?pay=` / `/wallet` 转 `topup=returning` 处理。
- 新增 31 例测试；site 全量 112 文件 / 699 测试通过；typecheck、build 通过。
- 限制：订阅外部支付可见性沿用充值网关全局 enable 字段（仅配订阅商品未配充值商品时入口隐藏）；epay 失败/取消统一轮询超时提示；裸 `/console/wallet` 回跳不会自动轮询。

### 第七批门禁
- `go build ./...` ✅；`go vet ./marketplace/...` ✅；`go test ./marketplace/... -count=1` ✅（99.4s，SQLite）+ MySQL/PostgreSQL 目标集 ✅。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（699 tests）。

---

## ShareLLM 全量对齐 · 第八批（2026-12-19）

### 市场图片生成/编辑与按次模型计价（task-20）
- 支持 `POST /v1/images/generations` 与 `/v1/images/edits`（JSON + multipart）；仅 OpenAI adaptor 渠道参与图片选路（DeepSeek/WorkBuddy/仅 Anthropic 拒绝 503）；被 task plugin 声明的模型仍走插件路径。
- per-call 计价：`ceil(imageCount × ModelPool.PerCallPriceMicro × 每模型/listing 倍率 × CoefficientMilli / 1,000,000)`，全程 `big.Int`、一次向上舍入；`TokenDebit=0`、`ToolDebit=TotalDebit`、`Tier=flat`、`PriceVersion=0`；`PerCallPriceMicro<=0` 明确 400，不回退 token 价。预冻结 pin 首冻结时刻与单价，重试/换家/outbound `n` 变化按差值调整。
- 结算按实际出图数量（响应 payload/流式 completed 事件），少出退差；空响应/`data:[]`/无 payload/上游失败/截断/超时/client abort 按既有规则退款（client abort 不低于请求数量）；多出沿用 settlement cap（`capped_micro`）。图片请求不注入 max_tokens/stream_options/store（买家自带 store 强制 false），直通体仅改上游模型名与用户假名；`service/image_billing.go` 对市场 session 跳过二次 token reserve（MP-HOOK）。
- 新增 `marketplace/image_relay_test.go` 完整 mock 链路测试（n=1/2/实际、object data、capped、multiplier override、系数、key 价格上限、余额不足、失败退款、换家、非支持渠道、缺价、n 越界、JSON/multipart edits、参数覆盖 n=3 补冻、n=129 拒绝、流式完成/EOF/超时、key 不回显、模型名回写、账本恒等式）。
- 测试结果：`go test ./marketplace/... -count=1`（120.6s）、`./relay/...`、`./service/...` 全通过；build/vet 通过。
- 已知限制（后续）：卖家上架 API 的 `sellablePoolModels` 仍要求 token 价目行，仅 `PerCallPriceMicro` 的图片模型暂不能通过卖家向导挂单（需扩展可售判定）；`ToolDebitMicro` 字段复用导致图片费用在旧 UI 文案显示为搜索/抓取费用（需前端适配）；图片模型验真探针/种子未做；展示价按广场倍率而市场按 listing 倍率×系数。

### 自定义 OAuth 登录与运营配置（task-19）
- 登录/注册页渲染 `status.custom_oauth_providers` 中已启用、非 google/github/linuxdo 的自定义提供方（安全图标渲染：图片 URL/站内相对地址/常见品牌名/首字母回退，不用 innerHTML）；点击 `POST /oauth/state {provider: slug, intent:'login', aff?}` → 按 authorization_endpoint/client_id/redirect_uri/scope/state 构造跳转；回调复用 `/oauth/$provider`。
- 新增 root-only 运营页 `/console/ops/oauth-providers`：列表、创建/编辑/删除、启停、18 字段表单（client_secret 只写不读、编辑留空保持）、Discovery（well-known/issuer）回填、回调地址展示/复制、错误中文映射；导航与测试同步。
- 新增 39 例测试；site 全量 117 文件 / 738 测试通过；typecheck/build 通过。

### 第八批门禁
- `go build ./...` ✅；`go vet ./marketplace/... ./relay/... ./service/...` ✅；`go test ./marketplace/... ./relay/... ./service/... -count=1` ✅。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（738 tests）。

---

## ShareLLM 全量对齐 · 第九批（2026-12-19）

### 图片模型可售/验真/巡检闭环（task-21）
- 可售判定统一为 `PerCallPriceMicro>0` 或当前生效 TierFlat token 价目；`CreateListing`、`AddListingModels`、卖家池目录、probe missing、vendor listableModels 共用；纯 token 缺价仍拒绝。
- 卖家模型预览新增 `per_call_price_micro`（官方单价）与 `buyer_per_call_price_micro = ceil(1 × 单价 × 每模型倍率 × 系数 / 1,000,000)`，与图片结算同公式同舍入；价格上限比较同口径（测试 unit=2,000,000, mult=333, coeff=500 → 333,000，若先舍入有效倍率会错成 334,000）。
- 图片验真探针：`POST /v1/images/generations` 最小 `{model,prompt,n:1}`，2xx + data 非空且每项有 url 或可解码 b64_json；失败原因不含 key/上游 body；`/models` 仍需含上游名。
- 绘图探针（drawing probe，能力/结构校验，非像素级真伪）：官方+候选同 prompt 各一次，比较 data 数量、url/b64 形式、b64 的 PNG IHDR/JPEG SOF 尺寸，usage 按既有容差；任一方失败/缺 data/坏 b64/缺尺寸或数量/形式/尺寸/token 不一致 fail-closed；两侧均无 usage 时仅按形状判定。
- 覆盖验真、巡检、relay 健康探活/恢复、卖家新增模型、custom ping、卖家 dry-run probe；WorkBuddy 仍仅 chat。`api_square` per-call 展示价改走同一 `Quote`（有供给取最低倍数×系数，无供给按官方×1.0），去掉 plaza 浮点 `math.Ceil`。`api_vendors` 允许 per-call 模型出现在 listableModels。
- 测试：新增 image 验真/绘图指纹 16 例/巡检/健康/可售/上架/编辑/预览/上限/custom ping/dry-run/square；`go test ./marketplace/... -count=1` 全量通过（119.6s），build/vet 通过。
- 已知遗留：带自定义请求头的图片挂单验真仍走 chat 探针（`headers.go`，需后续按能力分流）；图片模型在非 OpenAI adaptor 渠道会验真通过但选路拒绝图片（应使用 OpenAI adaptor 渠道）；卖家前端尚未消费 per-call 价格字段；`/plaza/models` 仍按 token 价目过滤（square 已支持）。

### 第九批门禁
- `go build ./...` ✅；`go vet ./marketplace/...` ✅；`go test ./marketplace/... -count=1` ✅（SQLite 全量）。

---

## ShareLLM 全量对齐 · 第十批（2026-12-19）

### 图片自定义请求头策略验真按能力分流（task-22）
- `headers.go` 的 `verifyPendingHeaders` 改用 `probeModelByCapabilityWithHeaders`，header 策略验真按能力走 chat/embedding/rerank/image 探针并带 candidate headers；`/models` 仍带 headers；分类/能力未知 fail-closed；上游 key/candidate header/原始 body 不进 probe/通知/审计。
- 共享探针 helper 参数化 headers，非 header 验真/指纹/巡检路径保持不变；测试覆盖 chat/embedding/rerank/image 成功与失败、2xx 非 200、未知能力、无 headers 默认路径、key 脱敏；`go test ./marketplace/... -count=1`（130.5s）与 race 目标测试通过。

### 卖家向导/文档适配按次图片模型（task-23）
- 前端核对后端真实字段：`/seller/vendors` 的 models 仍是 `[]string`，按次单价来自 probe/upstream/models 响应的 `per_call_price_micro` 与 `buyer_per_call_price_micro`。
- `ChannelModelsEditor` / `ListingEditDrawer` / `ModelPicker` / `preview.ts` / 新建渠道页支持纯按次图片模型可选、显示“按次 ¥X/次”、按倍率×系数预览买家价（未改倍率优先用后端 buyer 价，改动后按共享预览公式）、保存 payload 不误加 token 字段；token 模型逻辑保持。
- `/docs` images 章节补充 `/images/generations`、`/images/edits`、JSON/multipart、仅 OpenAI 适配器在售渠道、按次计费与失败/空响应/流式截断不扣费；示例模型动态选能力含 image 的在售按次模型；搜索/测试同步。
- 新增 10 例前端测试（含新建渠道按次模型 payload 仅 `model/upstream_model/multiplier_milli`）；site 全量 121 文件 / 755 测试通过；typecheck/build 通过。
- 遗留：卖家 `pool_models`/`seller models` 响应不含 capabilities（前端按 `per_call_price_micro` 显示按次，不按名称猜能力）；后端无实时预览 API（本地共享预览公式与结算同公式）。

### 第十批门禁
- `go build ./...` ✅；`go vet ./marketplace/...` ✅；`go test ./marketplace/... -count=1` ✅。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（755 tests）。

---

## ShareLLM 全量对齐 · 第十一批（2026-12-19）

### 广场模型列表支持按次计费模型（task-25）
- `/api/plaza/models` 对 `PerCallPriceMicro>0` 的模型不再要求 token 价目，仍要求 `enable_plaza=true` 且 served（平台渠道启用+ability enabled，排除 `mp:` 卖家渠道）；返回 `per_call_price_micro = ceil(单价 × plaza 倍率 / 1000)`（经 `Quote` per-call 路径，与 ratio 同步 `plazaPerCallPrice` 同口径）；`prices` 为零对象、`base_prices` 省略；token 模型行为不变。
- 新增测试：按次模型展示/取整、未上架/未服务/仅卖家渠道/retired/无价排除、token 回归、`plazaRatiosFor` 一致；`go test ./marketplace/... -count=1`（121.5s）通过。
- 备注：广场展示按微元向上取整而 new-api `ModelPrice` 为 float 元，极端非整千倍率时实际扣费可能少 <1 微元（与 token 广场同类）；`ClientConnectPanel` 的 Key 模型选择目前会列出广场按次模型，必要时前端后续过滤。

### Playground 流式回复与 Key 批量操作（task-24）
- Playground 默认流式：浏览器 fetch `/pg/chat/completions`（credentials + Bearer 会话令牌，401 刷新一次重试），解析 SSE `choices[0].delta.content`/错误事件/`[DONE]`，支持跨 chunk 拆行、非流式 JSON 回退、停止生成（AbortController）、清空/新会话取消在途请求；保留非流式开关；错误/停止时保留用户消息与已收部分回复。
- Key 列表新增多选/全选、批量删除（`POST /api/token/batch {ids}`，确认弹窗、错误在弹窗内展示、保留选择）与批量复制（`POST /api/token/batch/keys`，仅展示所选 id 的完整 key，只存组件 state，关闭即丢弃；不写日志/URL/本地存储）；单行操作保留。
- 更新文档 Playground note 为“默认流式、可切换非流式”；新增 30 例测试；site 全量 121 文件 / 774 测试通过；typecheck/build 通过。

### 第十一批门禁
- `go build ./...` ✅；`go vet ./marketplace/...` ✅；`go test ./marketplace/... -count=1` ✅。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（774 tests）。

---

## ShareLLM 全量对齐 · 第十二批（2026-12-19）

### 系统公告/置顶公告模块（task-26 + task-27）
- 新增 GORM 表：`system_notices`（content `text NOT NULL` 无默认值、is_pinned `not null` 无 DB 默认、created_at/updated_at bigint、updated_at 索引）与 `system_notice_reads`（user_id+notice_id 唯一索引、read_updated_at）；注册 AutoMigrate。
- 公开/用户 API：
  - `GET /api/notices`（匿名）：`{id,content,is_pinned,updated_at}`，置顶优先、updated_at/id 倒序；legacy `/api/notice` 不变。
  - `GET /api/notices/unread-pinned`（UserAuth）：当前用户未读置顶公告（无记录或 read_updated_at < notice.updated_at）。
  - `POST /api/notices/:id/pinned-read`（UserAuth）：以服务端公告当前 updated_at 为准 upsert，忽略客户端值（防伪造未来/旧值仍标记当前版）；并发重放不倒退；不存在 404。
- 管理端（RootAuth，admin 也 403）：`GET/POST /api/option/system-notices`、`PUT /:id`（省略 is_pinned 保留；每次更新 bump updated_at 使已读失效）、`PATCH /:id/pinned`（`is_pinned` 必填，状态真实变化才 bump）、`DELETE /:id`（清理已读）；内容 TrimSpace 后 1..5000 Unicode 字符；错误英文 message 供前端翻译；写操作走既有 RootAuth 审计、不记录正文。
- access token 路由规则补齐（unread-pinned/pinned-read → profile:read/write；管理 → option:read/write；匿名豁免清单加入 GET /api/notices）。
- 三方言实测：SQLite 3.50.4、MySQL 8.0.46、PostgreSQL 16.16（临时 Docker，测完清理）；fresh + upgrade（旧库迁移两次、旧用户保留、唯一约束违例、跨重启公告/已读保留、更新后重新未读），API 矩阵在 403/CRUD/已读/更新/删除一致通过；`go test ./controller/ -count=1` 143.7s、model/router/middleware 全通过；build/vet/lint/staticcheck 通过。
- 前端：
  - `/notices` 公开公告页（纯文本安全渲染、置顶优先、加载/空态/错误重试）；AppShell 顶部/移动菜单/页脚/⌘K 入口。
  - 登录后未读置顶横幅：显示最新未读+剩余条数；知道了/关闭均调 pinned-read 并刷新；失败保留横条可重试；未登录不请求鉴权接口；公告更新后重新提醒；刷新不重复。
  - `/console/ops/notices` root-only 管理页：列表、新建/编辑抽屉（5000 code point 计数）、置顶开关、删除确认、错误中文映射、保存脏检查；导航入口与测试同步。
  - 新增 22 例公告测试；site 全量 125 文件 / 798 测试通过；typecheck/build 通过。
- 备注：`updated_at` 为 int64 Unix 秒；写范围外必要改动仅 `middleware/access_token_routes.go` 与 `router/access_token_scope_test.go` 匿名豁免；未做浏览器视觉走查。

### 第十二批门禁
- `go build ./...` ✅；`go vet ./...` ✅；`go test ./controller/ ./model/... ./router/... ./middleware/... -count=1` ✅；三方言矩阵 ✅。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（798 tests）。

---

## ShareLLM 全量对齐 · 第十三批（2026-12-19）

### 站点账本（Site Ledger）后端（task-28）
- 新增模型 `site_ledger_categories`（name varchar(100) 唯一、sort_order 默认 0）与 `site_ledger_entries`（category_id、amount_cents 有符号整数分、occurred_at Unix 秒、note varchar(500)、created_by、时间戳），注册 AutoMigrate。
- RootAuth `/api/site-ledger/*`：分类 GET/POST/PUT/DELETE（名 trim 1..100、忽略大小写唯一；被账目引用 409）；账目 GET（p/page 兼容，page_size 默认 10 上限 100；category_id/keyword/from/to 闭区间 Unix 秒，按 occurred_at DESC,id DESC，item 带 category_name）/POST/PUT（全量替换、created_by 保留）/DELETE；summary 返回 `{total_count,total_income_cents,total_expense_cents,net_cents}`，同筛选；金额 ±1e12 分、note 500 字符；英文错误文案。
- PAT scope：读 `option:read`、写 `option:write`；access token 测试更新。
- 三方言实测 SQLite 3.50.4、MySQL 8.0.46、PostgreSQL 16.16（临时 Docker 清理）：迁移 fresh/upgrade 两次、唯一约束、旧数据与账目保留、CJK 长度边界、API CRUD/筛选/分页/汇总/引用保护矩阵；`go test ./controller -run 'TestSiteLedger'`、`make check` 相关门禁（fmt/lint/test）通过。

### 支付订单与站点账本运营页（task-29）
- `/console/ops/orders`（root-only）：实际接口为 `GET /api/user/topup` 与 `POST /api/user/topup/complete`（AdminAuth）；列表分页/状态/关键词（trade_no）、订单号/用户/金额/支付方式与渠道/状态/时间、pending 补单确认（成功失效相关 query）；无退款/对账接口故未伪造；普通管理员仍可在既有充值记录 tab 操作。
- `/console/ops/site-ledger`（root-only）：汇总卡（收入/支出/净额/条目数，同筛选）、筛选（关键词/分类/开始结束日期，按 Asia/Shanghai 自然日转 Unix 秒）、账目表（±¥ 着色、分页）、新增/编辑抽屉（元→分 BigInt 精确换算、金额/备注/时间校验）、删除确认、分类管理抽屉（新增/编辑/删除，重名与被引用 409 中文映射）、无分类引导、加载/空/错态。
- 新增 30 例测试；site 全量 128 文件 / 829 测试通过；typecheck/build 通过。
- 备注：支付订单页按 root-only，与后端 AdminAuth 存在范围差异（普通管理员仍可用 ops/users 充值记录）；`users` 旧充值记录 tab 与新页功能重叠；账本日期范围非法依赖后端 400 中文映射。

### 第十三批门禁
- `go build ./...` ✅；`go vet ./...` ✅；`make test` 全量 ✅；`go test ./controller -run 'TestSiteLedger|TestSystemNotice'` ✅；三方言矩阵 ✅。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（829 tests）。

---

## ShareLLM 全量对齐 · 第十四批（2026-12-19）

### 侧栏广告公开读取与保存校验（task-31）
- 新增 `GET /api/sidebar-ads`（匿名、DisableCache）：读取 option `console_setting.sidebar_ads` 并规范化返回 `{images:[3],texts:[3],manual_expires:{},rentable:[]}`；缺失/非法 JSON 返回空默认不 500；过滤过期 manual_expires、丢弃不安全 URL（仅空/站内 `/...`/http(s)，拒绝 `//`、反斜杠、控制字符、javascript/data 等）、text 超 60 rune 整槽清空、rentable 合法 key 去重保序。
- 新增 `PUT /api/sidebar-ads`（RootAuth、PAT `option:write`）：严格校验（结构/类型/槽数、URL 安全、text ≤60、manual_expires 未来 Unix 秒、rentable 合法 key），失败 400 英文 message 且不持久化；成功规范化后写 `model.UpdateOption("console_setting.sidebar_ads")` 并同步 OptionMap；审计仅记录 option key，不含广告内容；未知顶层字段忽略、`{}` 清空。
- 测试：规范化/GET 空脏数据/过期/安全 URL/PUT 21 组非法/持久化/权限（匿名 401、普通用户/admin 403、root 200）/不泄露 option；`go build ./...`、`go vet ./...`、`go test ./controller -run TestSidebarAds`、router/middleware 目标测试通过。
- 遗留：租位订单/指标与自动到期清空广告内容未做（manual_expires/rentable 仅过滤）；新英文错误暂未接入前端中文映射（待前端侧栏广告页）。

### 兑换码与审计日志运营页（task-30）
- `/console/ops/redemptions`（管理员可见，与 `/api/redemption` AdminAuth 一致）：搜索/分页（keyword/status）、状态映射（启用/禁用/已使用/过期推导）、额度按 `quota_per_unit` 折算 ¥；生成（name/quota/count/expired_time；返回 `string[]`；合规未确认错误映射；生成后弹窗展示完整 key 可复制，key 只存组件 state；部分失败保留已生成 key）；编辑/启停（status_only）/单删/批量删/清理失效；空/错/加载态。
- `/console/ops/audit`（root-only，与 AuditRead 仅 root 一致）：`GET /api/audit` 筛选/分页（username/category/token_ref/exclude_token_ref/request_id/success/日期按 Asia/Shanghai 自然日转 Unix 秒）；token_ref 输入 64 hex 校验、展示脱敏；列表时间/用户/类别/动作/路由/方法/状态码/结果/request_id/IP/摘要；详情抽屉纯文本展示 JSON metadata；不展示明文凭据。
- 新增 44 例前端测试；site 全量 132 文件 / 868 测试通过；typecheck/build 通过。
- 备注：审计 action 与未知 failure_reason 保留原始代码，常见项已翻译；日期筛选为自然日粒度；admin 页与 root-only 差异按后端实际权限说明。

### 第十四批门禁
- `go build ./...` ✅；`go vet ./...` ✅；`go test ./controller -run TestSidebarAds`、`go test ./router/ ./middleware/ -count=1` ✅。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（868 tests）。

---

## ShareLLM 全量对齐 · 第十五批（2026-12-19）

### 侧栏广告站点展示与运营配置（task-32）
- 公开侧栏广告模块（`site/src/features/ads`）：请求 `GET /api/sidebar-ads`，规范化/安全链接（仅 http(s)/站内相对；`rel="noopener noreferrer"` 新窗口）、图片加载失败隐藏槽、空槽且 rentable 显示“招租/虚位以待”占位、全空不占位；关闭按 Asia/Shanghai 自然日 localStorage 记忆；接入 `ConsoleSidebar` 底部（控制台所有页面）与公共页 ≥1680px 右侧 rail；失败静默不阻塞。
- root-only 运营页 `/console/ops/sidebar-ads`：3 图槽 + 3 文槽（图片/链接/文本/到期时间）、rentable 开关、实时预览、前端校验 + 后端英文错误中文映射（`errors.ts`）、保存 `PUT /api/sidebar-ads` 并刷新；导航/侧栏/命令面板入口与测试同步。
- 后端读侧修复：过期 `manual_expires` 槽位现在会同步清空图片/文字内容（此前仅丢弃过期时间戳导致到期广告仍展示）；更新 `controller/sidebar_ads_test.go` 断言，`go test ./controller -run TestSidebarAds` 通过，build/vet 通过。
- 新增 43 例前端测试；site 全量 137 文件 / 911 测试通过；typecheck/build 通过。
- 备注：租位订单/指标与自动到期清空存储内容仍未实现（读侧已按时间过滤）；公共右侧 rail 仅 ≥1680px；site 无 lint 脚本。

### 第十五批门禁
- `go build ./...` ✅；`go vet ./...` ✅；`go test ./controller -run TestSidebarAds` ✅。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（911 tests）。

---

## ShareLLM 全量对齐 · 第十六批（2026-12-19）

### 侧栏广告租位订单、审核与指标（task-33）
- 新增表：`mp_ad_orders`（订单状态机 pending_review/active/rejected/cancelled/expired、金额微元、起止时间、素材、审核信息）、`mp_ad_order_metrics`（order_id 唯一，impressions/clicks）、`mp_ad_slots`（6 槽占用行，`occupied_order_id`）；注册 AutoMigrate，迁移末尾 `EnsureAdSlots()` 幂等补齐 6 槽。
- 销售配置 option `console_setting.sidebar_ads_sale`：`{enabled,image_price_micro_per_day,text_price_micro_per_day,min_days,max_days}`，默认禁用（min 1/max 30）；启用时两类价格须 >0，价格上限 `MaxWalletQuota`。
- 用户 API（UserAuth；PAT 读 `wallet:read`、写 `wallet:write`）：
  - `GET /api/user/ad-slots`：sale 配置 + 6 槽状态（rentable/available/reason/price/active_order/pending_order；用户视角摘要不含 user_id/username）；
  - `GET /api/user/ad-slots/value?days=N`：按天报价（image/text 单槽总价）；
  - `POST /api/user/ad-slots/orders`：素材校验（image 需安全 image_url+target_url；text 需 1..60 rune+安全 target_url；URL ≤2048、仅 http(s)/站内 `/`）；`TryReserveUserQuota` 原子扣款，不足 402 `insufficient_balance`；锁槽行抢占，同槽仅一个 pending_review/active；建单失败补偿退款一次；
  - `GET /orders` 本人分页；`PUT /orders/:id/materials`（仅本人 pending_review）；`POST /orders/:id/cancel`（仅 pending_review，退全款；active 409）；`POST /metrics`（仅本人 active，非负、单次 ≤1,000,000、全 0 拒；累计）。
  - 懒过期：读写前 `expireAdOrdersTx` 把 active 且 expires_at<=now 置 expired 并释放槽；过期不退款，公开 sidebar-ads 由 manual_expires 隐藏。
- 管理 API（RootAuth；PAT 读 `option:read`、写 `option:write`）：
  - `GET /api/admin/ad-slots/status?days=14`：sale、槽位（含 user_id/username 当前订单摘要）、stats（窗口新单/收入（active|expired）/活跃/pending/指标汇总；days 1..365）；
  - `PUT /api/admin/ad-slots/config`；`GET /orders`（全部订单+username）；`POST /orders/:id/approve`（同事务置 active、开始/到期、把素材写入 `console_setting.sidebar_ads` 对应槽与 manual_expires，保留其他槽/rentable）；`POST /orders/:id/reject {note?}`（退全款，note ≤500）；审核审计 `ad_order.approve`/`ad_order.reject`（仅 id/slot/user/total，不含素材/原因）；`sidebarAdsMutationMutex` 串行化同进程 option 读改写。
- 并发/退款：取消与拒绝共用 `settlePendingAdOrder`（锁订单→owner/状态校验→CAS→释放槽→同事务退款；CAS 失败不退款，退款失败整体回滚）；三方言实测并发同槽恰好一单成功（修复 MySQL REPEATABLE READ 下 occupant 需锁定读）、双取消/取消vs拒绝/审核vs取消只退一次、并发双槽审核不丢更新。
- 三方言实测 SQLite 3.50.4 / MySQL 8.0.46 / PostgreSQL 16.16（临时 Docker 测后清理）：迁移 fresh/upgrade 两次、表/索引/唯一/6 槽行、旧数据保留、订单/审核/退款/并发/懒过期矩阵；`go test ./controller -run 'TestAdSlot|TestSidebarAds'`（20.4s）、`./model`、`./router`、`./middleware` 通过；build/vet/staticcheck 通过。
- 遗留：订单 status 仅精确枚举（不接受 pending）；指标为卖家自报参考值；跨实例 operator 全量 PUT 与审核并发仍可能后写覆盖（既有 option 全量写语义）；建单补偿失败依赖人工核对（极低概率）；懒过期无后台任务；前端 My Ads/管理页待下一批。

### 第十六批门禁
- `go build ./...` ✅；`go vet ./model/... ./controller/... ./router/... ./middleware/...` ✅；`staticcheck` ✅；三方言矩阵 ✅。

---

## ShareLLM 全量对齐 · 第十七批（2026-12-19）

### SC 积分账户、评价奖励与 SC 商店（task-35）
- 新增表：`mp_sc_accounts`（user_id 主键、balance bigint）、`mp_sc_ledger`（delta/reason/ref/note、唯一 `(user_id,reason,ref)`、ref/用户时间索引）、`mp_sc_shop_items`（name/description/price_sc/stock/enabled/sort_order/image_url）、`mp_sc_orders`（user/item 快照/quantity/unit/total/status/note/fulfilled）；注册 AutoMigrate，无 TEXT default、无浮点；`stock=-1` 不限、`0` 售罄。
- 用户 API（UserAuth；PAT `wallet:read/write`）：`GET /api/user/sc`（balance+ledger_count）、`GET /api/user/sc/ledger`（本人分页）、`GET /api/user/sc-shop`（balance+enabled 商品）、`POST /api/user/sc-shop/purchase {item_id,quantity}`（单事务锁商品→扣库存→条件扣余额→建 pending 订单→ledger `shop_purchase/order:<id>`；402 `insufficient_sc`、409 `insufficient_stock`）、`GET /api/user/sc-shop/orders`。
- 管理 API（RootAuth；PAT `option:read/write`）：SC 商品 CRUD（校验/安全 image_url；pending 订单存在时禁止删除，历史订单保留快照）、订单列表（含 username）、`fulfill`（pending→fulfilled，重复 409）、`cancel`（pending→cancelled，同事务退 SC+恢复有限库存，唯一 ref `order:<id>` 防双退）、`POST /api/admin/sc/adjust {user_id,delta,note/reason}`（余额不足/上限、审计 user.manage）、`GET/PUT /api/growth/review-config` `{daily_reviews_per_channel,sc_review_reward}`（默认 0/0）。
- 评价奖励：`POST /api/marketplace/reviews` 首次创建（`created=true`）后调用 `RewardReviewSC`（MP-HOOK）；ledger 唯一 ref `review:<id>` 幂等，重复 POST/更新不补发；日限按“同一买家+同一卖家渠道（seller_id）+上海自然日最多 N 次”，N=0 或 reward=0 关闭；奖励失败仅记日志、不影响评价响应。
- 并发/幂等：统一锁序 order→item→account；SQLite 序列化、MySQL/PG `lockForUpdate`；条件 UPDATE 防超卖/负余额；并发双购（5 抢 3 仅 3 成功；余额 250 仅 2 次）、并发取消/fulfill、并发同一评价奖励仅 1 次、日限 1 下双 listing 并发仅 1 次均通过。
- 三方言实测 SQLite 3.50.4 / MySQL 8.0.46 / PostgreSQL 16.16（临时 Docker 测后清理）：`controller -run TestSC` 三方言全过（含迁移 fresh/upgrade 两次、旧数据保留、购买/退款/奖励/并发/API 矩阵）；`marketplace -run TestReviewRewardSC` 三方言全过；`go test ./marketplace -count=1`（176.7s）、`./controller`、`./model`、`./router`、`./middleware` SQLite 全量通过；build/vet/staticcheck 通过。
- 遗留：评价奖励失败无重试（需运营 adjust 补发）；admin adjust 非客户端重试幂等（每次独立 ref）；商品硬删；无 DB CHECK（条件更新保证）；marketplace 路由组既有 PAT 静态声明缺失（未扩大范围）；三方言仅跑目标测试集，全量集为 SQLite。

### My Ads 与广告运营页（task-34）
- `/console/ads`（登录可见，导航“使用→我的广告”）：sale 禁用提示、6 槽状态/日价/占用/待审核、租位下单（天数/素材校验、BigInt 总价、安全 URL 规则、402 余额不足跳钱包）、订单分页/状态筛选、pending 改素材/取消（确认+退款提示）、active 起止与剩余、rejected/cancelled 退款提示、拒绝原因；加载/空/错态。
- `/console/ops/ad-slots`（root-only，ops 导航“广告租位”）：7/14/30 天窗口、stats（新单/收入/投放中/待审核/曝光/点击）、6 槽占用（含用户名）、销售配置（元↔微元精确换算、启用价格/天数校验）、订单审核抽屉（素材安全预览、通过二次确认、拒绝原因≤500+退款提示），approve 后刷新公开 sidebar-ads 与管理缓存。
- 错误中文化：`features/ads/errors.ts` 与 `features/admin/errors.ts`（含 402 insufficient_balance、槽位冲突、素材校验、pending 冲突、配置校验等）；素材仅安全 http(s)/站内 `/` 才渲染图片/链接，其余纯文本+不安全提示。
- 新增 61 例测试；site 全量 144 文件 / 973 测试通过；typecheck/build 通过。
- 备注：未做 `/wallet/ads` redirect（仓库无此旧路径）；未调用 `/api/user/ad-slots/value`（前端用单价×天数 BigInt，与后端口径一致）；用户订单无 metrics 字段，买家页未显示指标；rentable 仍由 sidebar-ads 页维护。

### 第十七批门禁
- `go build ./...` ✅；`go vet ./...` ✅；三方言 SC/review 矩阵 ✅；marketplace/controller/model/router/middleware 全量 SQLite ✅。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（973 tests）。

---

## ShareLLM 全量对齐 · 第十八批（2026-12-19）

### SC 删除差评与评价移除配置（task-37）
- 配置 option `channel_review.config`：`{sc_remove_bad_cost:int, bad_rating_threshold:int}`，默认 `{0,3}`（cost 0 关闭；threshold 0..5，缺省 3）；`GET/PUT /api/channel-review/config`（RootAuth；PAT `option:read/write`；PUT 严格校验、写 DB+OptionMap、审计仅 key）；读取侧对损坏/越界值逐字段归一。
- `POST /api/channel-review/reviews/:id/remove-sc`（UserAuth；PAT `wallet:write`）：评价存在且 callers=卖家（非卖家/不存在统一 404 不泄露存在性）、非自评（400）、仅差评 rating<=threshold（400）、已隐藏/重复 409、成本未启用 400、余额不足 402 `code:insufficient_sc`；单事务锁评价行→锁 SC 账户→ledger `review_remove/review:<id>` 唯一 ref→条件扣款→条件隐藏 `status=hidden WHERE status='visible'`；任一失败整体回滚；返回 `{review,balance,cost}`（卖家视图匿名码，无买家身份）；审计 `channel_review.remove_sc`（review/listing/cost/balance_after，不含买家）。
- 测试：配置 9 类非法/边界、权限、审计、阈值边界（2/3 星可、4/5 不可、阈值调 5 后可）、非卖家/自评/已隐藏/余额不足、并发 4 次仅 1 次成功 1 次扣款、隐藏失败回滚与重试、评分聚合/公开/卖家/管理可见性回归；SQLite/MySQL 8.0.46/PostgreSQL 16.16 目标集通过（临时 Docker 清理）；`go test ./marketplace -count=1`（137.7s）、controller/router/middleware 全量 SQLite 通过；build/vet/staticcheck/lint 通过。
- 遗留：未加 hidden_by/hidden_reason 列（仅 status=hidden；原因记录在 SC ledger 与审计）；一评价仅可 SC 移除一次（ledger ref 唯一，运营重新 show 后再移除 409 不二次扣款）；`MP_ENABLED=false` 时移除接口 500（配置接口正常）；SQLite 多连接并发失败方可能 SQLITE_BUSY 500（MySQL/PG 行锁下为 409）；审计新 action 待前端中文映射；未加 RequireActiveSeller。

### SC 商店、账户流水与运营配置页（task-36）
- 用户 `/console/sc-shop`（登录可见；导航“使用→SC 商店”）：SC 余额/流水笔数，商品区（仅 enabled；stock -1 不限/0 售罄/正数剩余；安全图片 URL 失败隐藏；售罄/下架禁用购买），购买弹窗（数量 1..100、整数总价、余额/库存/上架校验、`insufficient_sc` 中文+获取提示链接、`insufficient_stock` 等映射；成功刷新所有 sc 查询），我的订单（状态筛选/分页/中文状态/数量与金额/备注/时间），SC 流水（分页、delta 正负着色、reason 中文映射、ref/note/时间）。
- 运营 `/console/ops/sc-shop`（root-only，ops 导航）：商品列表/新建/编辑/删除（字段校验与后端一致、pending 订单 409 中文）、订单列表/筛选/分页 + fulfill/cancel（可选备注 ≤500、cancel 退款恢复库存提示、失败内联错误）、评价奖励配置 `GET/PUT /api/growth/review-config`（0..1e6、日限口径说明、0 关闭）、管理员 SC 调整（user_id/delta 非 0/原因 ≤500、余额不足/上限/用户不存在中文映射、成功显示调整后余额）。
- 新增 90 例测试；site 全量 151 文件 / 1065 测试通过；typecheck/build 通过。
- 备注：站点暂无独立 Growth 页，SC 获取提示链接 `/console/reviews`；后端 `note must not exceed 500 characters` 与账本共用文案；前端为 mock fetch 契约测试，真实接口/三方言由后端覆盖。

### 第十八批门禁
- `go build ./...` ✅；`go vet ./...` ✅；staticcheck/lint ✅；三方言 SC/channel-review 目标集 ✅；marketplace 全量 SQLite ✅。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（1065 tests）。

---

## ShareLLM 全量对齐 · 第十九批（2026-12-19）

### 市场音频（Speech/Transcriptions）按次计费（task-38）
- 协议：`POST /v1/audio/speech`（JSON）、`POST /v1/audio/transcriptions`、`POST /v1/audio/translations`（multipart）；新增 endpoint kinds 与固定上游路径；仅 OpenAI adaptor 且非 WorkBuddy 渠道参与选路（DeepSeek/仅 Anthropic base 503）；重试换家继承 pin 的 per-call 单价与首冻结时刻。
- 按次计价：每成功请求 1 call，`ceil(1 × ModelPool.PerCallPriceMicro × 有效倍率 × 系数 / 1e6)`，`OfficialCost=1×单价`，`Tier=TierFlat`、`PriceVersion=0`；缺 per-call 价 400 不回退 token 价；`QuoteInput` 新增 `CallCount`，原图片 `ImageCount` 字段/行为不变。
- 预冻结/结算：`PrepareBilling` 走 `prepareAudioBilling`（不估算 token/max_tokens/stream_options/passthrough）；`PostAudioConsumeQuota` 加 MP-HOOK：marketplace 时用 `SettleRelay` 的微元 quota 并跳过原音频 token 价、不再因 totalTokens=0 清零；`SettleBilling` 使用同一 quota；`AudioHelper`/OpenAI audio handler 报告响应是否可用（空 body/非音频 2xx/空转写文本判失败退款）；不统计 server tools；`mp_requests.endpoint` 记录音频类型、新增 `call_count` hop（无 schema 变更）；音频 token 仅作展示；账本 `tool_debit` 承载按次费并三方对平。
- 验真/指纹/巡检：新 `marketplace/audio_probe.go` + 内嵌 1s JFK WAV fixture（go:embed）；探针先 speech（2xx+audio/*+非空+可解析容器），400/404/405/415/422/501 或 2xx 非音频时回退 transcription multipart（2xx+非空 JSON text）；401/402/403/429/5xx 不回退；结果写 `audio_mode=speech|transcription`；指纹同输入比较模式/格式/非空结构与可选 usage（5%/≤3），模式/格式不一致/单边 usage/空数据/失败 fail-closed；巡检、健康探活/恢复、卖家新增模型、custom ping、dry-run、header 策略均按能力分流（headers 复用能力探针，speech/ASR 回退均带 candidate headers）。
- 可售：`PerCallPriceMicro>0` 音频模型可进入 seller catalogue/listing；纯音频/按次音频走 audio 探针，token 计价的 text+audio 聊天模型仍走 chat 探针。
- 测试：新增 `marketplace/audio_relay_test.go`（speech 按次、n/chat 字段无关、transcriptions/translations、倍率/系数/模型倍率、余额不足、缺价、500 换家退款、空响应退款、key 不回显、账本对平、不支持渠道 503）并扩展 verify/jobs/model_health/headers/custom_channel/quote/seller_models/relay_integration 测试；`go test ./marketplace/... ./relay/... ./service/... -count=1` 全通过（marketplace 184.1s）；build/vet 通过。
- 遗留：ASR 依赖真实语音 fixture（个别上游要求不同采样/更长音频会 fail-closed）；TTS 指纹为结构级非水印级；ASR 不比较转写字面一致；音频模式未缓存（每次先 speech 再按需回退）；TTS SSE 裸 EOF 按截断退款（fail-closed）；纯音频模型若仅配 token 价（PerCallPriceMicro=0）音频请求 400 不回退 token 扣费；前端文档/UI 待下一批。

### 第十九批门禁
- `go build ./...` ✅；`go vet ./marketplace/... ./relay/... ./service/...` ✅；`go test ./marketplace/... ./relay/... ./service/... -count=1` ✅。

---

## ShareLLM 全量对齐 · 第二十批（2026-12-19）

### 文档补音频协议（task-39）
- `/docs` 新增 `audio` 章节（images 之后、embeddings 之前，进 TOC/搜索）：`POST /v1/audio/speech`（JSON，音频二进制输出）、`/v1/audio/transcriptions`、`/v1/audio/translations`（multipart，JSON text/usage），curl/Python/Node 示例；仅 OpenAI 适配器在售渠道；按次计费（1 次调用 × 模型按次单价 × 渠道价格比例 × 倍率，一次向上取整，不按 token/字符/秒，缺价 400 不回退 token），失败/空音频/非音频 2xx/空转写文本退款；明确不支持实时 WebSocket 音频/按秒计费。
- 示例模型从 square 中筛选 `capabilities 含 audio && per_call_price_micro>0`，否则 `<音频模型ID>` 占位提示配置按次价；quickstart 多协议卡片新增 Audio Speech、Audio Transcriptions/Translations，footnote 与 text 多协议说明交叉引用；搜索关键词覆盖 speech/translations/按次/非音频内容。
- 文档文案遵循 copy-terms 术语限制（用“渠道价格比例×倍率”表达）；docs 测试 22 例；site 全量 151 文件 / 1071 测试通过；typecheck/build 通过。
- 备注：公共模型广场仅暴露 capabilities 与 per_call_price_micro，无法区分 TTS/ASR 模型；示例共用同一按次 audio 模型，文案未虚构模型专属端点。

### IP 直连申请与审核（task-40）
- 新增表 `mp_direct_ip_applications`（kind/address/node/note/status/reject_reason/reviewed_by/reviewed_at、三组索引）与 `mp_direct_ip_addresses`（address 主键占用锁、application_id）；注册 AutoMigrate，SQLite/MySQL/PG 兼容。
- 配置 option `direct_ip.config` `{enabled,min_topup_cents,node_options}`，默认禁用；管理 GET/PUT 严格校验（min 0..1e12、node 1..50 可打印去重最多 100、空 node_options 表示不限节点）、读侧宽松归一。
- 用户 API（UserAuth；PAT `wallet:read/write`）：`GET /api/user/direct-ip`（config、eligible、累计充值分（success TopUp money 用 decimal 求和后一次四舍五入到分）、pending/approved）；`GET /applications` 本人分页；`POST /applications`（enabled/累计资格/无 pending/同地址占用、kind ipv4/ipv6/domain 严格校验、node 在选项内、note ≤500；事务锁用户行+地址锁表保证并发同地址仅一单；错误 400/403/409 英文）；`POST /:id/cancel`（pending→cancelled 释放地址，审计）。
- 管理 API（RootAuth；PAT `option:read/write`）：`GET/applications`（含 username、status 精确枚举）、`POST /:id/approve {node?}`（pending→approved、记 reviewed_by/at、node 校验、审计 `direct_ip.approve` 不含 note）、`POST /:id/reject {note?}`（pending→rejected、释放地址、审计 `direct_ip.reject` 不含原因）、`GET/PUT /config`（审计 option.update 仅 key）；审批仅落库，不调用外部防火墙/无外部 token。
- 地址规范：IPv4/IPv6 用 net.ParseIP 并按版本压缩规范、拒绝前导零/CIDR/映射；domain 小写 2+ labels、总长 4..253、label 1..63、TLD≥2 含字母、拒绝 URL/端口/路径/空白/控制字符/非 ASCII；空 node 允许表示未指定。
- 三方言实测 SQLite 3.50.4 / MySQL 8.0.46 / PostgreSQL 16.16（临时 Docker 测后清理）：迁移 fresh/upgrade 两次、旧数据保留、5 用户同地址并发仅 1 成功无残留锁、同用户多地址仅 1 pending、approve vs reject 单胜单审计、双 cancel/approve 单胜；`go test ./controller -count=1`（163.8s）、router/middleware/model 全通过；build/vet/staticcheck 通过。
- 遗留：approved 地址持续占用，暂无释放接口/无过期自动释放；审批仅记录（外部防火墙同步后续）；用户可 1 pending + 历史 approved（`approved` 仅最近一条）；未额外限流；前端申请/审核页待下一批。

### 第二十批门禁
- `go build ./...` ✅；`go vet ./model/... ./controller/... ./router/... ./middleware/...` ✅；staticcheck ✅；三方言矩阵 ✅；`go test ./controller -count=1` ✅。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（1071 tests）。

---

## ShareLLM 全量对齐 · 第二十一批（2026-12-19）

### 发票申请、开票与审核（task-42）
- 配置 option `invoice.config` `{enabled,min_amount_cents,email_required,kinds:[{code,name,tax_rate_bps}]}`，默认 `{false,0,false,[]}`；严格写/宽松读；`GET/PUT /api/admin/invoices/config` RootAuth（审计 option.update 仅 key）。
- 新增表 `mp_invoice_requests`（user_id、kind/kind_name 快照、tax_rate_bps、amount/tax/face 分、title/tax_no/email/note、status、invoice_no、reject_reason、reviewed_by/at、时间）；索引 (user_id,status)/(status,created_at)/invoice_no；注册 AutoMigrate，SQLite/MySQL/PG 兼容。
- 金额口径：可用开票额度 = 该用户 success TopUp 的 money（decimal 求和后一次四舍五入到分）− 本人 pending+issued 的 amount_cents（rejected/cancelled 释放；issued 保持占用）；`tax_cents=round(amount×tax_rate_bps/10000)`（half away from zero）、`face_amount_cents=amount+tax`；kind 快照；并发创建在事务内锁用户行重算额度，三方言 2000 分并发 3×1000 恰好 2 成功 1 拒绝、1000 分并发 2×1000 恰好 1 成功。
- 用户 API（UserAuth；PAT `wallet:read/write`）：`GET /api/user/invoices`（config + total/used/available）；`GET /requests` 本人分页/status；`POST /requests {kind,amount_cents,title,tax_no?,email?,note?}`（enabled/kind/最小额/额度/email_required/长度校验；错误英文；快照返回）；`POST /requests/:id/cancel`（仅 pending 释放；非 pending 409、他人 404）。
- 管理 API（RootAuth；PAT `option:read/write`）：`GET /api/admin/invoices/requests`（含 username、status 精确枚举）；`POST .../issue {invoice_no,note?}`（pending→issued；invoice_no trim 1..100、全局查重+进程内互斥防并发同号；非空 note 覆盖原 note，空保留）；`POST .../reject {note?}`（pending→rejected 释放额度，原因 ≤500）；重复/非 pending 409；审计 `invoice.request/cancel/issue/reject`（仅 id/金额/号，不含 title/tax_no/email/note/原因）。
- 三方言实测 SQLite 3.50.4 / MySQL 8.0.46 / PostgreSQL 16.16（临时 Docker 测后清理）：迁移 fresh/upgrade 两次、旧数据保留、并发额度/同号开票（恰好 1 成功 1 409）、issue vs reject 互斥单审计、取消单胜；`go test ./controller/ ./model/ ./router/ ./middleware/ -count=1`（controller 192.1s）全通过；build/vet 通过。
- 遗留：不生成/上传/下载发票文件、不投递邮件/税务；`invoice_no` 无 DB 级唯一（单进程互斥+代码查重；多实例并发同号可能冲突）；前端 My Invoices/审核页待下一批。

### IP 直连申请与审核页（task-41）
- 用户 `/console/direct-ip`（导航“使用”组）：累计充值/门槛/资格/未开启与未达标提示（钱包链接）、当前 pending/approved 摘要；申请表单（kind ipv4/ipv6/domain、address 按后端校验、node 选项、note ≤500）、提交后刷新；申请记录分页/状态筛选/取消确认；错误中文映射（未配置/未达标/pending/占用/校验/409/404）。
- 运营 `/console/ops/direct-ip`（root-only）：配置（enabled、min_topup 元↔分 BigInt、node_options 多行解析/校验）、审核列表（含 username、状态筛选/分页）、通过（可选 node 覆盖，空保留；配置未加载时 fail-closed 禁用通过）与拒绝（note ≤500）；明确提示审批仅落库、不调用外部防火墙；错误中文化。
- 新增 114 例前端测试；site 全量 159 文件 / 1172 测试通过；typecheck/build 通过。
- 备注：仓库无 `/wallet/direct-ip` 旧路径，未加 redirect；列表刷新失败沿用缓存；审批不自动生效已如实提示。

### 第二十一批门禁
- `go build ./...` ✅；`go vet ./...` ✅；三方言发票/直连/SC/广告矩阵 ✅；controller/model/router/middleware 全量 SQLite ✅。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（1172 tests）。

---

## ShareLLM 全量对齐 · 第二十二批（2026-12-19）

### 我的发票与发票审核页（task-43）
- 用户 `/console/invoices`（登录可见；导航资金组“我的发票”；`console.tsx` scopeGroups buyer/seller 资金过滤加入 `/console/invoices` 并补 scope 测试）：可开票额度/累计/已占用/门槛/kind 或未开启提示+钱包链接；申请表单（kind 名称/税率、amount 元↔分 BigInt 精确、全部额度、税额/价税合计实时预览 `(amount*bps+5000)/10000` 与后端 decimal 半值进位一致、title/tax_no/email/note 校验）；提交错误映射（未启用/kind/额度/最小额/email 必填等）；我的申请筛选/分页/税额与状态/取消确认+额度释放提示；空/错/加载态。
- 运营 `/console/ops/invoices`（root-only；ops 导航“发票审核”）：配置（enabled、min 元↔分、email_required、kinds 增删与 code/name/税率 0..50%/唯一/最多 20 校验）；审核列表（含 username、金额/抬头/税号/邮箱/备注/状态/发票号/拒绝原因/时间）；pending 可开票（invoice_no 1..100 必填唯一、可选管理员备注覆盖或空保留；confirm）或拒绝（原因 ≤500 可空；confirm 提示释放额度）；409/404 错误中文化；明确提示本批不生成/上传/下载发票文件、不投递邮件/税务。
- 新增 107 例前端测试；site 全量 169 文件 / 1269 测试通过；typecheck/build 通过。
- 备注：无 `/wallet/invoices` 旧路径未加 redirect；`note must not exceed 500 characters` 与站点账本共用映射；用户金额上限 `Number.MAX_SAFE_INTEGER` 分（远高于实际额度）。

### 第二十二批门禁
- `cd site && bun run typecheck && bun run test && bun run build` ✅（1269 tests）。

---

## ShareLLM 全量对齐 · 第二十三批（2026-12-19）

### 卖家 SC 移除差评的公开配置接口（task-44）
- 新增 `GET /api/channel-review/removal-config`（UserAuth；匿名 401，普通用户/admin/root 200；PAT `wallet:read`）：只读返回 `{sc_remove_bad_cost,bad_rating_threshold}`，与管理员 GET 共用读侧归一化（cost 损坏/负→0、>1e12 钳制；threshold 缺失/越界→3，显式 0 合法）；仅两字段、无写入口。
- 原 RootAuth `/api/channel-review/config` GET/PUT 行为不变；测试覆盖匿名/角色、公共与 admin 值一致、payload 仅两字段、10 组存储归一化、原 admin 校验/审计回归、PAT scope；`go build ./...`、`go vet ./...`、`go test ./controller -run TestChannelReview`、`./router ./middleware` 通过。
- 备注：仅 SQLite 跑本用例（未设 MySQL/PG DSN）；改动只读 OptionMap/路由注册，无 schema/SQL 变更。

### 卖家 SC 移除差评、评价移除配置与审计标签（task-45）
- 卖家评价面板：读取 `removal-config`；仅 config 成功、cost>0、`status=visible`、`rating<=threshold` 时显示「用 SC 移除差评（成本 SC）」并渲染操作列；config 失败/非法/未加载 fail-closed 整体隐藏；隐藏评价无按钮。确认弹窗（复用 ConfirmDialog）说明成本不退/立即隐藏/不再展示/不计公开评分/仅差评/每评价一次；调用 `POST /api/channel-review/reviews/:id/remove-sc`；成功 toast 并失效 reviews/square/sc 查询；失败保留弹窗+中文错误，402 余额不足附 `/console/sc-shop` 链接；进行中禁用；错误映射含 disabled/not bad/self/not found/already removed/insufficient_sc/500。
- 运营 `/console/ops/reviews` 顶部新增「差评移除配置」：`GET/PUT /api/channel-review/config`，cost 0..1e12、threshold 0..5，0 关闭说明，校验/保存/错误中文化/成功后失效 `['channel-review']`。
- 审计页：新增 `auditActionLabel` 映射 `channel_review.remove_sc`、`invoice.{request,cancel,issue,reject}`、`direct_ip.{request,cancel,approve,reject}`、`ad_order.{approve,reject}` 等新 action 中文，未知保留原值；OpsAuditPage/AuditDetailDrawer 接入并补测试。
- 新增/更新测试：seller-reviews 19 例、review-removal-config 6 例、audit-labels 2 例等；site 全量 171 文件 / 1294 测试通过；typecheck/build 通过。
- 备注：site 无 lint；首次并行全量出现一次既有 `new.test.tsx` 时序失败，单跑及后续全量通过（既有 flaky）；审计页未知 action 保留原始标识。

### 第二十三批门禁
- `go build ./...` ✅；`go vet ./...` ✅；`go test ./controller -run TestChannelReview`、`./router ./middleware` ✅。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（1294 tests）。

---

## ShareLLM 全量对齐 · 第二十四批（2026-12-19）

### IP 封禁台账与本地 WAF 中间件（task-46）
- 新增表 `mp_ip_bans`（ip/reason/minutes/expires_at/created_by/created_at/lifted_at/lifted_by；索引 ip+lifted+expires、expires、created）与占用表 `mp_ip_ban_slots`（ip 主键、ban_id；保证同一 IP 同时最多一条 active ban）；注册 AutoMigrate，SQLite/MySQL/PG 兼容。
- 配置 option `waf.config` `{enabled,default_ban_minutes}`（默认 `{false,60}`，1..43200；严格写/宽松读）；`GET/PUT /api/admin/waf/config` RootAuth（写 option+OptionMap、审计仅 key）。
- 管理 API（RootAuth；PAT 读 `option:read`/写 `option:write`）：
  - `GET /api/admin/waf/bans?status=&keyword=&page=&page_size=`：分页/状态（active|lifted|expired）/keyword（ip/reason，`!` 转义 LIKE）、item 含计算 status、按 created_at DESC,id DESC、page_size 上限 100；
  - `POST /api/admin/waf/bans {ip,minutes?,reason}`：IP 严格 net.ParseIP 规范化（IPv4 点分/IPv6 小写压缩；拒空白/CIDR/端口/前缀）、minutes 缺省用配置 1..43200、reason 1..255、已有 active 409 `IP is already banned`；slot 事务抢占，MySQL deadlock/PG serialization/SQLite busy 重试最多 8 次收敛到赢家；审计 `waf.ban {ip,minutes,reason}`；
  - `POST /api/admin/waf/bans/:id/lift`：仅 active 可解除（条件更新+删 slot），lifted/expired 409、不存在 404；审计 `waf.unban {ip}`。
- 中间件 `middleware/waf.go` 挂 `router.Use(...)`（鉴权/业务前）：仅 enabled 时生效，禁用零 DB 查询；每次启用请求读 OptionMap + 按索引查 active ban；客户端 IP 用 `c.ClientIP()` 遵循 TRUSTED_PROXIES（未信任 XFF 忽略）；拦截 `/api`（含状态/登录/管理端）、`/v1`、`/v1beta`、`/pg`、`/mj`、`/:mode/mj`、`/dashboard/billing`，静态/SPA（`/`、`/assets`、`/console`、legacy `/dashboard/overview`）放行；403 `/api` 返回 `{success:false,message:"Your IP address is blocked.",message_key,code:"ip_blocked"}`，relay 返回 OpenAI error envelope `type/code ip_blocked`；不泄露 reason；DB 查询失败 fail-open（记录错误）以避免全站不可用。
- 三方言实测 SQLite 3.50.4 / MySQL 8.0.46 / PostgreSQL 16.16（临时 Docker 测后清理）：迁移 fresh/upgrade 两次、slot 唯一、旧数据保留、并发双封仅一成功（`-count=5`）、lift/过期/再封、中间件拦截/放行/代理 IP/恢复；`go test ./controller -run TestWAF`、model/router/middleware 全通过；build/vet 通过。
- 遗留：无 Cloudflare/外部防火墙同步；root 被封后需换 IP/改库 `lifted_at` 或等 OptionMap 重载（SYNC_FREQUENCY）恢复；过期 stale slot 由下次创建回收；中间件启用态每请求一次 OptionMap 读+一次索引查询（无缓存）。

### WAF 封禁管理运营页（task-47）
- `/console/ops/waf`（root-only；ops 导航 root-only“WAF 封禁”+盾牌图标）：配置区（enabled + default_ban_minutes 1..43200，保存/错误中文/加载重试/重置基线；明确提示仅本地台账、不同步外部防火墙、拦截 `/api` 与 relay、静态页不受影响、root 自封恢复方式）；新建封禁弹窗（IP/IPv6 与后端对齐校验、分钟留空沿用默认、原因 1..255、409 已封禁定位 IP 字段、400/500 弹窗内提示）；列表（状态筛选/关键词/分页、IP/原因/时长/时间/状态中文 Tag/解除信息、仅 active 行有解除按钮、ConfirmDialog 提示解除后立即恢复、409/404/500 处理、空/筛选空/错态、当前页清空回第 1 页）。
- 错误映射补齐 WAF 全部实际文案 + 中间件 403 `ip_blocked`；审计标签补 `waf.ban/waf.unban`；新增/更新 9 个测试文件 54 例；site 全量 177 文件 / 1336 测试通过；typecheck/build 通过。
- 备注：先前全量出现既有 `site-ledger-page.test.tsx` 秒数为 00 时 datetime-local 归一化偶发失败，单跑及后续全量通过（既有 flaky）；site 无 lint；未做真实浏览器 E2E。

### 第二十四批门禁
- `go build ./...` ✅；`go vet ./...` ✅；三方言 WAF 矩阵与并发压测 ✅；controller/model/router/middleware 目标集 ✅。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（1336 tests）。

---

## ShareLLM 全量对齐 · 第二十五批（2026-12-19）

### 卖家申请中心与申请审核（task-48）
- 新增表 `mp_applications`（user_id、type certification/new_model/unban、listing_id、model、message、status pending/approved/rejected、review_note、reviewed_by/at、时间；索引 (user_id,status)/(status,created_at)/(type,status)）；注册 AutoMigrate，三方言兼容。
- 用户 API（UserAuth；`/api/marketplace/seller/applications`）：GET 本人分页（type/status 筛选、按 created_at DESC,id DESC、用户视图不含 reviewed_by/user_id）；POST `{type, listing_id?, model?, message}`：message trim 1..1000；certification/unban 需 listing_id 为本人未删除 listing（不存在/非本人统一 404 `Listing not found`，model 为空）；new_model 需 model 1..100（小写规范化）且 listing_id=0；同用户同 type+目标仅一条 pending（事务锁用户+查重；并发同目标仅一成功）；创建 pending。未实现用户取消。
- 管理 API（RootAuth；`/api/marketplace/admin/applications`）：GET 全部（含 username/user_id/reviewed_by，type/status 筛选、分页上限 100）；POST `:id/approve {note?}` / `:id/reject {note?}`：仅 pending（否则 409），note trim ≤500 写 review_note，reviewed_by=root/reviewed_at=now；审计 `application.approve`/`application.reject`（id/type/user/listing/model，不含 message/note）；审批仅记录工作流，不自动改 listing 状态/不新增模型/不解封。
- PAT scope：用户 `profile:read/write`（具体以代码为准），管理 `option:read/write`；更新 access_token 规则与测试。
- 三方言实测 SQLite 3.50.4 / MySQL 8.0.46 / PostgreSQL 16.16（临时 Docker 测后清理）：迁移 fresh/upgrade 两次、索引/无 DB 默认值、旧数据保留、同目标并发仅一成功、approve/reject 竞争单胜单审计；`go test ./controller -run TestApplication` 三方言全过（25s）、router/middleware/model 与邻居回归通过；build/vet 通过。
- 遗留：审批不自动执行副作用；用户取消未做；管理 keyword 可选未加；路由按 `marketplace.Enabled()` 挂载；SQLite 多连接极端竞争同 DirectIP 模式。

### 申请中心与申请审核页（task-49）
- 卖家 `/console/applications`（登录可见；分享组；`console.tsx` 将其归入 seller scope 默认侧栏）：类型/状态筛选+分页；提交表单（certification/unban 选择本人 listing，空列表提示并链接 `/console/listings`；new_model 模型名 trim+小写；message Unicode ≤1000；409/404/400 中文）；列表显示类型/目标/留言摘要/状态/审核备注/时间；空/错/加载态；明确提示审批为人工工作流不自动改状态。
- 运营 `/console/ops/applications`（root-only；ops 导航）：类型/状态筛选+分页；username+#id、目标、完整留言、审核备注/审核人/时间；pending 通过/拒绝 ConfirmDialog（备注 ≤500 可空；400 弹窗内、409/404 toast+刷新）；审计标签 `application.approve/reject` 中文；明确提示不自动改动。
- 新增 83 例前端测试（page 16/validation 10/errors 27/ops review 13/errors 15/root 2 等）；site 全量 183 文件 / 1419 测试通过；typecheck/build 通过。
- 备注：用户视图无 user_id（契约）；后端无用户取消故无取消入口；共享 `note must not exceed 500 characters` 沿用既有映射；site 无 lint。

### 第二十五批门禁
- `go build ./...` ✅；`go vet ./...` ✅；三方言申请矩阵 ✅；controller/model/router/middleware 目标集 ✅。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（1419 tests）。

---

## ShareLLM 全量对齐 · 第二十六批（2026-12-19）

### 用户用量分析聚合接口（task-50）
- 新增 `GET /api/log/self/analytics`（UserAuth；PAT `usage:read`，与 log/self/stat 等一致）：`days` 缺省 7、合法 1..90，非法 400 `Invalid analytics range`（code `invalid_analytics_range`）；只统计当前用户 `logs.type=2` 消费日志；窗口按 Asia/Shanghai 自然日闭区间 `[from 00:00, 次日 00:00)`。
- 响应：`range{days,from,to}`、`totals{requests,quota,prompt_tokens,completion_tokens,total_tokens}`、`daily`（连续补零升序）、`models`（Top20，按 quota/requests/model 排序）、`models_other`、`truncated`（去重模型>20）、`generated_at`；`totals=sum(daily)=sum(models)+models_other` 对平；`requests` 为消费日志数（含 quota=0）；`quota=SUM(logs.quota)` 原值非货币、未做 quota_per_unit 换算；`total_tokens=prompt+completion`；错误/充值/管理等日志排除。
- 实现：三条 SQL 聚合在 DB 侧完成（totals 1 行/daily ≤90 行/models ≤21 行），日分桶按方言：SQLite/PG `(created_at+28800)/86400`，MySQL `FLOOR(...)`，ClickHouse 预留 `intDiv`；修复 GORM 链复用导致 GROUP BY 泄漏；只读、不新增 schema/索引；`models[].model` 空串原样保留。
- 三方言实测 SQLite 3.50.4 / MySQL 8.0.46 / PostgreSQL 16.16（临时 Docker 测后清理）聚合矩阵与 HTTP 权限/截断/错误码；`go test ./controller -run TestLogAnalytics`、router/middleware/model 目标集通过；build/vet 通过。
- 遗留：未验证 ClickHouse 日志库（无实例；已预留分支）；无 `(user_id,type,created_at)` 复合索引，超大历史扫描成本依赖现有索引；400/500 文案前端已映射。

### 买家用量分析页（task-51）
- `/console/analytics`（登录可见；导航“使用→用量分析”）：7/30/90 天范围切换（显示后端 `range.from~range.to`）；总览卡（请求数、实付 quota→¥、输入/输出/总 tokens，复用 `formatCount`/`formatYuan`/`quotaToMicro` 与 `/api/status` 的 quota_per_unit，失败回退 1e6）；按日趋势复用现有 `UsageChart`（请求数/实付/tokens 指标切换，quota→微元、tokens 适配）；Top 模型排行+横向比例条（可切换实付/请求数排序，`truncated` 时显示说明并追加“其他模型”桶，避免与真实 `other` 模型 key 冲突）；首载骨架/空态/错误重试；页头“查看使用记录”按范围带 `preset`/`start`/`end`/`view=usage` 链接 `/console/records`。
- 错误码中文映射（invalid_analytics_range/analytics_query_failed 等）；文案全走 copy.ts 并纳入 copy-terms 买家守卫；新增 18 例 analytics 测试；site 全量 186 文件 / 1437 测试通过；typecheck/build 通过。
- 备注：卖家角色模式下侧栏不显示“使用”组（既有角色切换设计），切回买家/URL 直达可用；jsdom 无 canvas，页测试 mock echarts 走降级分支验证宿主与 aria；未做真实浏览器视觉验收。

### 第二十六批门禁
- `go build ./...` ✅；`go vet ./...` ✅；三方言日志聚合矩阵 ✅；controller/model/router/middleware 目标集 ✅。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（1437 tests）。

---

## ShareLLM 全量对齐 · 第二十七批（2026-12-19）

### 成长等级与成长值（task-52）
- 新增表 `mp_growth_tiers`（level unique、name、min_growth、benefits、时间戳）；注册 AutoMigrate；表空时幂等写入默认 5 档（Lv.1..Lv.5，min_growth 0/100/500/2000/10000，benefits 空串；不覆盖运营修改）。
- 成长值口径：仅本人 `TopUp.status='success'` 的 `money`（decimal 精确转分）；每笔 `growth=floor(money_cents/100)`（每满 ¥1 = 1 成长值，单笔不足 ¥1 不计；不跨单合并）；总成长=各笔之和；以 TopUp 为事实源，无独立 ledger。
- API：
  - `GET /api/growth/tiers`（UserAuth，PAT `wallet:read`）→ `{tiers:[...]}` 按 level 升序；
  - `GET /api/user/growth` → `{growth, tier|null, next_tier|null, progress:{current,span,remaining,to_next,percent}}`（tier=min_growth<=growth 最高档；最高档 percent=100；无 tier/next 为 0）；
  - `GET /api/user/growth/history?page=&page_size=`（兼容 p，上限 100）→ PageInfo items `{id,trade_no,money_cents,growth,created_at}`，仅本人 success TopUp，按 create_time DESC,id DESC；
  - `PUT /api/growth/tiers`（RootAuth，PAT `option:write`）：1..20 档；level 1..99 严格升序唯一；首档 min_growth=0、后续严格递增且 0..1e12；name 1..50；benefits ≤500；事务内删多余档/就地更新/新增；审计 `growth.tiers.update`（仅 count/levels，不含权益全文）。
- 三方言实测 SQLite 3.50.4 / MySQL 8.0.46 / PostgreSQL 16.16（临时 Docker 清理）：`TestGrowth*`（种子幂等/不覆盖、24 类非法、PUT 替换/审计、成长值与进度边界 0/99/100/250.50/500/2000/10000/12345.67、history 分页、权限/PAT、迁移 fresh/upgrade 两次与旧数据保留）全部通过（32.6s）；`go build ./...`、`go vet` 目标通过。
- 遗留：本批仅等级/成长值/权益说明配置；benefits 仅展示，不自动发放免费模型窗口/勋章/奖章；无 growth ledger；未跑 controller 全量套件（按收尾指令只跑目标集）。

### 成长与权益页及等级配置页（task-53）
- 用户 `/console/growth`（登录可见；资金组；`console.tsx` scopeGroups 让买家/分享者资金组可见）：当前成长值/等级/下一档进度（progress 字段、最高档提示、无 tier 处理）、等级阶梯（level/name/min_growth/benefits，当前档标注，benefits 空显示未配置说明，不虚构权益）、成长记录分页（充值单/金额/成长值/时间）、说明成长值来源与链接钱包充值；明确告知不含免费模型窗口/荣誉勋章。
- 运营 `/console/ops/growth-tiers`（root-only；ops 导航）：档位列表增删/编辑（level、name、min_growth、benefits），前端校验与后端一致（1..20、level 1..99 唯一升序、首档 0、min_growth 严格递增 0..1e12、name 1..50、benefits ≤500）；保存 `PUT /api/growth/tiers`、错误中文化、成功 toast+刷新；说明等级按成长值自动匹配、不自动发放额外权益。
- 新增 40 例左右测试（用户页 8 项、运营 UI 11 项、校验 13 项、错误 2 项、root 守卫 2 项等）；site 全量 191 文件 / 1473 测试通过；typecheck/build 通过（最后修复 `name at index` 与发票错误映射冲突后已复跑全量 test + build 成功）。
- 备注：两个未使用文案 key 保留（`adminGrowth.emptyRowLevel`、`consoleGrowth.overview.nextRemaining`）；管理端 `name at index N...` 统一映射为等级名称错误；未做真实浏览器视觉验收。

### 第二十七批门禁
- `go build ./...` ✅；`go vet ./model ./controller ./router ./middleware` ✅；三方言成长矩阵 ✅；router growth scope ✅。
- `cd site && bun run typecheck && bun run test && bun run build` ✅（1473 tests）。

---

## ShareLLM 全量对齐 · 第二十八批（2026-12-20）

### 成长值管理员调整与调整记录（task-54）
- 新增表 `mp_growth_adjustments`（user_id 复合索引 + created_at、有符号 delta、reason varchar(500)、operator_id、ref 唯一、created_at；注册 AutoMigrate，fresh 与 upgrade 两条路径都建表）。
- 成长值总量改为「本人成功充值成长值 + 全部调整 delta」，仍是整数精确累加（逐单 floor 后再加调整），下限截断到 0，任何路径都不会把负值交给等级计算；充值仍是唯一的正向计费来源，本包不发放权益。
- `POST /api/growth/adjust`（RootAuth，PAT `option:write`）body `{user_id, delta, reason}`：user_id 正整数、delta 非零且 |delta| ≤ 1e12、reason trim 后 ≤500（可空）；事务内先 `SELECT ... FOR UPDATE` 锁用户行（SQLite 由写锁串行化，helper 自动跳过）再读总量，扣减后 <0 返回 409 `growth must not become negative`，成功后写一行 ledger 并返回 `{user_id, growth, delta, ref}`；审计 `growth.adjust` 记 target/delta/reason/growth_after/ref。
- `GET /api/user/growth/adjustments?page=&page_size=`（UserAuth，PAT `wallet:read`）→ PageInfo items `{id, delta, reason, created_at}`，只读本人，按 created_at DESC,id DESC；operator_id 与 ref 不外泄。
- 错误文案统一加 `growth ` 前缀（`Invalid growth adjustment payload` / `growth user_id ...` / `growth delta ...` / `growth reason ...` / `Growth adjustment user not found` / `growth must not become negative` / `Failed to adjust growth`），因为运营端错误映射是无上下文的关键字匹配，与 SC 调整（`user_id must be a positive integer`、`delta must not be zero`、`delta is out of range`、`reason must not exceed 500 characters`）和 WAF/广告位同名字样必须能区分。
- 用户页 `/console/growth` 新增「调整记录」区块：增量符号着色（正数 brand、负数 danger）、原因、时间、空态/错误重试/分页，说明成长值=充值+调整；运营页 `/console/ops/growth-tiers` 新增「成长值调整」表单（用户 ID/调整值/原因，前端校验与后端一致，400/404/409 中文映射，成功 toast 显示调整后总量并清空表单、失效 `['growth']` 查询）。
- 三方言实测 SQLite 3.50.4 / MySQL 8.0.46 / PostgreSQL 16.16（临时 Docker，测后清理）：`TestGrowthAdjustments`（授予/扣减/与充值叠加/归零允许/负值 409/未知用户 404/9 类非法 payload/分页与越权/审计）与 `TestGrowthMigrationMatrix`（fresh + upgrade 两次，含新表列/索引）全部通过；`TestGrowth*` 三方言 24.1s 通过；`go build ./...`、`go vet ./model ./controller ./router ./middleware`、router 成长 scope 通过。
- 前端新增 12 例（用户页调整区块 1 例并扩展渲染与错误断言、运营表单提交/前端拦截/409 映射 3 例、表单校验 6 例、错误映射 2 例）；site 全量 191 文件 / 1485 测试通过；typecheck/build 通过。
- 遗留：本批只做成长值调整；免费模型窗口与计费联动仍缺运营口径（平台补贴如何在 marketplace 预冻结/结算里落账），荣誉勋章/奖章商店、`auto-convert`、窗口 reset/renew 未做；未跑 controller 全量套件。

---

## ShareLLM 全量对齐 · 第二十九批（2026-12-21）

### 荣誉勋章 v1（task-55）
- 新增表 `mp_growth_medals`（code 唯一 slug、name、description、icon、min_growth、sort、enabled、时间戳），注册 AutoMigrate，fresh 与 upgrade 两条路径都建表。
- 勋章是纯展示荣誉：不写用户授予行，读取时按「当前成长值 ≥ min_growth」判定 `earned`，成长值回落后同一枚勋章自动变灰；只有启用中的勋章下发给用户端。
- API：
  - `GET /api/user/growth` 增加 `medals[]{code,name,description,icon,min_growth,sort,earned}` 与 `earned_medals`，与 tier/progress 同一次读取；
  - `GET /api/growth/medals`（RootAuth，PAT `option:read`）→ 完整配置（含停用项）；
  - `PUT /api/growth/medals`（RootAuth，PAT `option:write`）整体替换：≤50 枚；code 小写 slug 1..32 且载荷内唯一（后端统一转小写）；name 1..50；description ≤200；icon ≤16；min_growth 0..1e12；sort 0..10000；审计 `growth.medals.update` 只记 count/codes。
- 文案与等级/调整彻底区隔：勋章用自己的 `code at index` / `medal name at index` / `medal min_growth at index` / `medal sort at index`；运营端错误映射里这些 `... at index` 改成按开头匹配，否则会截获发票（`kind code at index`）与广告位（`description at index`）的同名文案。
- 用户页新增「荣誉勋章」区块（点亮/未点亮标签、所需成长值、空态、错误重试）；运营页新增勋章配置（增删、启用停用、排序，前端校验与后端一致）。
- 顺带修掉两个到期即红的时间炸弹：sidebar-ads 的两个用例把「未来到期」写死成 2026-12-20，今天已过期导致套件变红，改成 2031-12-20。
- 三方言实测 SQLite 3.50.4 / MySQL 8.0.46 / PostgreSQL 16.16（临时 Docker，测后清理）：`TestGrowthMedals`（阈值点亮/停用隐藏/回落变灰/16 类非法载荷/替换与重新添加/审计）与 `TestGrowthMigrationMatrix`（含新表列与唯一索引）通过；`TestGrowth*` 三方言 31.5s 通过；`go build ./...`、`go vet ./model ./controller ./router ./middleware`、router 成长 scope 通过。
- 前端新增 12 例（用户页勋章 1 例、运营勋章 UI 3 例、勋章校验 6 例、错误映射 2 例；另修 2 例到期用例）；site 全量 191 文件 / 1497 测试通过；typecheck/build 通过。
- 遗留：奖章商店（SC 购买/履约/发货）与免费模型窗口（平台补贴口径待定）未做；未跑 controller 全量套件。

---

## ShareLLM 全量对齐 · 第三十批（2026-12-21）

### 每周免费模型窗口 v1（task-54）
- 新增表 `mp_free_windows`（user_id 唯一索引、week_key varchar(16)、starts_at/expires_at/created_at/updated_at 均为 bigint 且无数据库默认值），注册 AutoMigrate，fresh 与 upgrade 两条路径都建表；窗口每人每周一行，换周时原地替换而不是追加。
- 口径：窗口是**时间区间**而不是小时额度（默认 5 小时、上限 168 小时），开启后连续 N 小时内运营清单里的模型免费，到期自动结束，不累计、不结转；每周（固定 +08:00 的 ISO 周）只能开启一次；`min_tier_level` 以上才可开启（0 表示不限制）；只覆盖平台自营模型，**模型市场的卖家供给不参与**（卖家仍要被结算，平台补贴需要独立的账目口径，本批不做）。
- 计费不改算式：`relay/helper/price.go` 在按量/按次两条定价成功出口调用 `applyFreeWindowGrant`，命中后把 PriceData 的所有 ratio/price/Quota/QuotaToPreConsume 置零并标记 `FreeModel`，即复用既有免费模型路径，不动预冻结/结算/退款算术；`TieredBillingSnapshot`（表达式计费不读这些 ratio）与 marketplace 请求直接跳过。
- API：
  - `GET /api/user/free-window`（UserAuth，PAT `wallet:read`）→ `{enabled,hours,min_tier_level,models,eligible,active,can_start,week_key,starts_at,expires_at,remaining_seconds}`；
  - `POST /api/user/free-window/start`（UserAuth，PAT `wallet:write`）：关闭 400、等级不足 403、本周已用 409，成功返回开启后的同一结构；
  - `GET /api/growth/free-window`（RootAuth，PAT `option:read`）、`PUT /api/growth/free-window`（RootAuth，PAT `option:write`）：hours 1..168、min_tier_level 0..99、开启时至少一个模型、模型清单 trim + 去重且 ≤100，保存到 option `growth.free_window` 并审计 `growth.free_window.config`（只记 enabled/hours/min_tier_level/models）；
  - `POST /api/growth/free-window/reset`（RootAuth，PAT `option:write`）body `{user_id}`：清除该用户本周窗口（误开撤回），审计 `growth.free_window.reset`；已免费结算的请求不回补。
- 并发与方言：开启在事务内先 `SELECT ... FOR UPDATE` 锁用户行（SQLite 由写锁串行化，helper 自动跳过），同周并发的两次开启只有一次成功；配置解析对损坏 JSON/越界值回落到安全默认（关闭 + 默认 5 小时）。
- 用户页 `/console/growth` 新增「免费模型窗口」区块：未开放/等级不足/本周可开启/进行中/本周已用五种状态、剩余时间、开始与结束时间、免费模型标签与「卖家供给的模型不参与」说明，开启按钮 toast 并失效 `['growth']` 查询；运营页 `/console/ops/growth-tiers` 新增窗口配置（开关 + 时长 + 门槛 + 每行一个模型的清单，条数实时显示）与「重置用户的免费窗口」表单，前端校验与后端一致。
- 三方言实测 SQLite 3.50.4 / MySQL 8.0.46 / PostgreSQL 16.16（临时 Docker，测后清理）：`TestGrowthFreeWindow`（默认关闭、8 类非法配置、非 root 403、保存归一化、开启/本周重复 409、覆盖大小写与过期、等级门槛 403 与充值后放行、按用户隔离、reset 撤回、换周单行替换、关闭后立即失效、审计）、`TestFreeWindowGrant`（价格全清零 + 图片基数清零、未列模型/他人/过期不免费）与 `TestGrowthMigrationMatrix`（含新表列与唯一索引）通过；`TestGrowth*` 三方言 25.7s 通过；`go build ./...`、`go vet ./relay/helper ./controller ./model ./router ./middleware`、自定义分析器（`bin/llmjar-lint`）与 `make fmt-check` 通过；router 成长 scope 测试通过。
- 前端新增 11 例（用户页窗口 3 例、运营窗口 UI 3 例、窗口表单校验 5 例）；site 全量 191 文件 / 1508 测试通过；typecheck/build 通过。
- 遗留：平台补贴不在 marketplace 预冻结/结算里落账，所以 marketplace 请求一律不参与窗口；窗口续期/加成（`free-benefit/renew-quote|renew`）与奖章商店未做；未跑 controller 全量套件。

---

## ShareLLM 全量对齐 · 第三十一批（2026-12-21）

### 奖章商店 v1（task-56）
- 口径：SC 商店的商品可以绑定一枚成长勋章（`medal_code`）。订单**发货时**把该勋章永久授予买家（新表 `mp_owned_medals`，`(user_id, code)` 唯一），购买的勋章不随成长值回落而变灰；勋章仍不发放任何额度/折扣，纯粹是荣誉展示。购买时只扣 SC、不授予（发货才交付），取消只可能发生在待处理订单，因此不存在回收路径。
- 新表 `mp_owned_medals`（user_id+code 唯一索引、order_id、created_at；无数据库默认值），注册 AutoMigrate，fresh 与 upgrade 两条路径都建表；`mp_sc_shop_items` 新增 `medal_code`（varchar(32) NOT NULL，无数据库默认值）。
- 写入口径：商品创建/编辑时 `medal_code` 先 trim + 转小写，非空必须命中已配置的勋章（`medal_code must match a configured medal`），长度 ≤32（`medal_code must not exceed 32 characters`）；发货在 `FulfillSCOrder` 同一事务内授予，重复发货因订单已非 pending 而 409，唯一索引保证不会重复授予。
- 读口径：`GET /api/user/growth` 的勋章视图新增 `purchased` 字段；`earned` = 成长值达标 **或** 已购买，`earned_medals` 同步计入。停用的勋章仍然对所有人隐藏。
- 页面：运营 SC 商店商品抽屉新增「赠予荣誉勋章（可选）」+ 说明，前端校验与后端一致；用户 SC 商店商品卡显示「含荣誉勋章」标签与「发货后点亮、不随成长值回落」说明；成长页勋章卡对购买获得的勋章显示「SC 商店购买」标签并替换门槛说明。
- 三方言实测 SQLite 3.50.4 / MySQL 8.0.46 / PostgreSQL 16.16（临时 Docker，测后清理）：新增 `TestSCMedalShop`（未知/超长 code 拒绝、绑定归一化、购买不授予、发货授予并计入成长视图、重复发货 409 且不重复授予、取消不授予、他人不可见、解绑后不再授予），`TestSCMigrationMatrix` 增加 `medal_code` 列与 `mp_owned_medals` 表/唯一索引校验，`TestSC*` + `TestGrowth*` 三方言 62.4s 通过；`go build ./...`、`go vet ./model ./controller ./router ./middleware` 通过。
- 前端新增 4 例（商品表单绑定映射/归一化与超长拦截 2 例、成长页购买勋章标签 1 例，并补齐既有表单与 PUT 载荷断言）；site 全量 191 文件 / 1511 测试通过；typecheck/build 通过。
- 遗留：勋章仍不能作为可转让/可过期商品；奖章商店没有独立的运营发货队列（复用 SC 订单）；靓号、`auto-convert`、视频按秒计费仍未做。

---

## ShareLLM 全量对齐 · 第三十二批（2026-12-21）

### 渠道靓号 v1（task-57）
- 口径：靓号是**渠道的可记编号**（4–12 位纯数字），全站唯一，用 SC 购买，可绑定到自己的一个渠道；绑定后渠道列表显示「渠道名 · 靓号」。它不改变路由、计费或供应，只是公开编号。
- 定价由运营按「号码规律分档」配置，默认关闭：`growth.vanity_config = {enabled, tiers:[{code,name,patterns[],min_len,price_sc}]}`。规律词表：豹子（repdigit）/顺子（straight）/回文（palindrome）/ABAB/重复块（repeated）/整百（round）/普通（plain）；同一规律只能属于一档，位数不足该档时不适用，价格 0 的档位等于不售卖。开启时至少一档必须有价，前端不自行定价。
- 新表 `mp_vanity_numbers`（number 唯一索引、user_id 索引、listing_id、tier_code、pattern、price_sc、created_at，全部无数据库默认值），注册 AutoMigrate，fresh 与 upgrade 两条路径都建表。
- API：
  - `GET /api/user/vanity/quote?number=`（UserAuth，PAT `wallet:read`）→ 规律/分档/价格/是否可售（不写入）；
  - `GET /api/user/vanity`（`wallet:read`）→ 本人号码；`GET /api/user/vanity/showcase`（`wallet:read`）→ 已绑定的公开号码；
  - `POST /api/user/vanity/purchase {number, listing_id}`（`wallet:write`）：不可售/规律没有定价 400、渠道不属于本人 400、渠道已有靓号 400、号码被占 409、SC 不足 402；SC 扣款与号码占用在同一事务提交，账本 ref 为 `vanity:<number>`（`(user_id, reason, ref)` 唯一索引兜住重复扣款）；
  - `GET/PUT /api/growth/vanity-config`（RootAuth，`option:read` / `option:write`）并审计 `growth.vanity.config`（只记 enabled 与档数）。
- 页面：分享页 `/console/listings` 新增「渠道靓号」面板（号码输入 + 绑定渠道选择 + 后端报价 + 购买 + 我的号码表），渠道名优先显示靓号；运营页 `/console/ops/growth-tiers` 新增「渠道靓号定价」（开关 + 每档标识/名称/规律多选/最少位数/价格 + 增删），前端校验与后端一致。
- 三方言实测 SQLite 3.50.4 / MySQL 8.0.46 / PostgreSQL 16.16（临时 Docker，测后清理）：新增 `TestVanityPatternDetection`（14 个号码分类）、`TestVanityConfigValidationAndPurchase`（9 类非法配置、报价、购买扣款与账本、重复购买 409、不可售、余额不足 402 不占用、渠道归属与重复绑定、公开展示）与迁移矩阵新增 `mp_vanity_numbers` 列/唯一索引校验；`TestVanity|TestGrowth|TestSC` 三方言 60.1s 通过；`go build ./...`、`go vet`（含自定义分析器）通过。
- 前端新增 7 例（靓号面板 3 例、号码校验与错误翻译 2 例、运营定价保存与拦截 2 例）；site 全量 192 文件 / 1518 测试通过；typecheck/build 通过。
- 遗留：靓号暂不能转让/回收（退款口径未定），未在公开广场卡片上展示（当前只在渠道列表与靓号公开展示接口）；视频按秒计费、`auto-convert`、窗口续期、模型目录扩充仍未做。

---

## ShareLLM 全量对齐 · 第三十三批（2026-12-21）

### 免费窗口续期（task-58）
- 口径：窗口进行中时可以用 SC 按小时续期，单次上限由运营设置（`renew_max_hours`，1–168，默认 24），单价 `renew_price_sc_per_hour`（0 = 不开放续期，默认关闭）。窗口总长永远不超过「开启后 168 小时」，被截断时只按实际延长的小时数计费。
- 模型：`growth.free_window` 增加两个字段（读取时对越界值回落到安全默认），`FreeWindowState` 增加 `renew_price_sc_per_hour` / `renew_max_hours` / `can_renew`；`RenewFreeWindow` 在事务内锁窗口行与 SC 账户，延长 `expires_at` 并写账本（reason `window_renew`，ref `window:<user>:<week>:<新到期时间>`，`(user_id, reason, ref)` 唯一索引兜住重放）。
- 拒绝口径：窗口未开启/已结束 409；运营未定价 400；小时数越界 400；SC 不足 402（窗口不延长、号码与余额都不变）。
- API：`POST /api/user/free-window/renew {hours}`（UserAuth，PAT `wallet:write`）→ `{state, balance}`；`PUT /api/growth/free-window` 接受并校验两个新字段。
- 页面：用户页窗口卡片在进行中时显示续期表单（小时数、单价、实时费用、可续期提示与到顶提示）；运营页窗口配置新增「续期单价（SC/小时）」与「单次续期上限（小时）」，前端校验与后端一致。
- 三方言实测 SQLite 3.50.4 / MySQL 8.0.46 / PostgreSQL 16.16（临时 Docker，待测后清理）：扩展 `TestGrowthFreeWindow`（续期延长与按小时扣费、账本 reason/delta、一周上限只收剩余小时、非法小时数、余额不足 402、窗口已结束 409、未定价 400），`TestGrowth*` 三方言通过。
- 前端新增 3 例（用户续期流程 1 例、运营续期字段校验与保存 2 例并补齐既有断言）；site 全量 typecheck / test / build 通过。
- 遗留：续期不支持退款，未做「加成」（延长倍率/并发）与 `auto-convert`。

## 暂停点与后续待办（2026-12-19 当前工作树提交）

当前分支 `feature/sharellm-parity` 已累计提交 29 批对齐工作；第二十七批后暂停，第二十八批（成长值调整）、第二十九批（荣誉勋章）恢复推进。剩余未对齐的大项（建议按此顺序推进）：

### 1) 成长/权益深化
- 免费模型窗口已做（第三十批）：每周一次、时长可配、等级门槛、列表内模型走既有免费模型路径；marketplace 请求不参与（卖家补贴口径仍未定）。窗口续期/加成（`free-benefit/renew-quote|renew`）待做。
- 荣誉勋章已做（第二十九批，纯展示）；奖章商店已做（第三十一批：SC 商品绑定勋章，发货时永久授予）；窗口续期已做（第三十三批，SC 按小时续期、上限内截断计费）；自动转换（`auto-convert`）与窗口加成仍未做。

### 2) 渠道靓号（Vanity Numbers）
- 已做（第三十二批）：运营按规律分档定价（`growth.vanity_config`，默认关闭）、号码分类（豹子/顺子/回文/ABAB/重复/整百/普通）、SC 购买扣款与占用、绑定自己的渠道并在渠道列表展示、公开号码展示接口、分享页购买面板与运营定价页。转让/回收未做。

### 3) 卖家/分享者侧剩余
- Codex/Claude/Gemini/Grok/Antigravity 等 OAuth 凭据接入（当前仅 WorkBuddy OAuth + API Key/多 Key 分组；Codex 仅有渠道级 refresh 代码，未接入 marketplace 供给）。
- 共享看板/账号广场（Account Square）/共享钱包/诚信保证金（Fidelity Deposit）/证书池公开页（当前 trust pool 仅运营侧）；多 Key 凭据的独立增删/覆写/测活页面（当前 listing 分组 + 编辑键）。
- Chat Presets（ShareLLM 为可配置聊天客户端预设）、Route Center（Key 路由池/权重/模型映射）、Site Smart GM 增强。

### 4) 视频/其他网关协议
- 视频生成（ShareLLM 按分辨率/秒计价；当前仅图片/音频按次、文本/嵌入/重排/Gemini/Responses/Messages）；如要支持需扩展按秒/分辨率计费与异步任务查询/回调。
- 独立 `/v1/tools/search` / `/v1/tools/fetch` 市场按次端点（当前仅模型内置 search/fetch 工具费，DeepSeek 独立工具 API 尚未接入 marketplace 模型池与验真）。
- 模型目录扩充（当前 22 个标准模型/5 官方渠道；目标对齐 ShareLLM 155+ 模型与 24 厂商，需补官方价目与渠道模型映射，避免臆造价格）。

### 5) 运营后台剩余
- Growth Tiers 已做；Contributors（分享者/贡献者管理）、Proxies（代理池/渠道代理选择；当前渠道仅单 proxy URL）、Auto Router、WAF 外部同步（Cloudflare/RainYun；当前仅本地台账+本地 403 中间件）、系统通知/邮件通道管理、性能/磁盘缓存页等。

### 6) 认证/安全与国际化
- Telegram/QQ 机器人（当前仅 Telegram 登录/绑定相关）；邮箱策略前端提示与更多登录方式；站点多语言（site 当前仅中文 copy，ShareLLM 有 i18n 切换；需先建 i18n 基础设施再逐步翻译）。

### 7) 已知工程遗留（与本批无关但记录）
- `site` 无 lint 脚本（仅 typecheck/vitest/build）；部分测试存在并行负载下偶发（如 `new.test.tsx`、`site-ledger-page.test.tsx` 秒数 00 时 datetime-local 归一化），单跑或重跑通过。
- 三方言验证仅覆盖各批目标矩阵；根模块全量测试为 SQLite；ClickHouse 日志库未实机验证。
- 管理员根路径 `/api/admin` 与 relay 被 WAF 本地中间件拦截（root 自封需换 IP/改库或等 OptionMap 重载）；Cloudflare 不同步。
- 多实例下部分唯一性依赖进程内互斥（invoice_no、SC 等目标）；跨实例并发需后续加 DB 锁/唯一索引。
