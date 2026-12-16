# LLM Jar 生产部署

## 服务器

- 生产地址：`https://llmjar.com`（`www.llmjar.com` 同样可用）
- DNS：Cloudflare，DNS only 模式
- SSH：维护者本机 SSH 配置中的生产别名是 `us1`；文档命令仍用 `<SERVER>` 占位
- 系统：Ubuntu 22.04.5 LTS x86_64
- 应用目录：`/opt/llmjar`
- 二进制：`/opt/llmjar/new-api-linux`
- 源码目录：生产机当前没有 `/opt/llmjar/src`，也没有安装 Go；不要按旧流程在生产机编译
- SQLite：`/opt/llmjar/one-api.db`
- 环境文件：`/etc/llmjar.env`（含 `MP_KEY_SECRET`，权限 `600 root:root`）
- systemd：`llmjar-app.service`（socket activation，监听 127.0.0.1:3001），运行用户 `llmjar`
- nginx：`/etc/nginx/sites-available/llmjar`；80 全量 301 到 `https://llmjar.com`，443 → `127.0.0.1:3000`
- 证书：Let's Encrypt，`/etc/letsencrypt/live/llmjar.com/`，certbot 自动续期
- API 入口域名（网关不校验 Host，全部反代到同一个后端，Key/模型/计费通用）：
  - `https://llmjar.com/v1`、`https://www.llmjar.com/v1` — 站点配置 `/etc/nginx/sites-available/llmjar`
  - `https://api.llmjar.com/v1` — `/etc/nginx/sites-available/llmjar-api`，灰云直连 `156.238.225.132`，长请求首选
  - `https://api.tipig.cloud/v1` — 同文件，测试/上游用
  - `https://openllm.ccwu.cc/v1` — `/etc/nginx/sites-available/openllm.ccwu.cc`（2026-12-16 新增），域名走 Cloudflare 代理，证书 `/etc/letsencrypt/live/openllm.ccwu.cc/`；注意 Cloudflare 约 100 秒超时会中断超长流式请求
  - 新增一个入口只需加 DNS A 记录指向 `156.238.225.132`、照抄 `llmjar-api` 写 nginx 站点并 `certbot certonly --webroot -w /var/www/acme -d <域名>`，无需改代码或发版
- 日志：`journalctl -u llmjar-app -f`

## 常用命令

```bash
systemctl status llmjar-app
systemctl restart llmjar-app
journalctl -u llmjar-app -n 100 --no-pager
nginx -t && systemctl reload nginx
curl -s http://127.0.0.1:3000/api/status
```

## 部署前强制同步

任何生产部署都必须先同步远端代码和线上状态，禁止用未同步的本地副本直接覆盖生产。

1. 先同步远端：`git fetch origin && git status -sb`。本地分支必须包含最新 `origin/mp`；落后时先 merge 或 rebase，解决冲突后再构建。
2. 部署前记录线上状态：
   ```bash
   ssh <SERVER> 'sha256sum /opt/llmjar/new-api-linux; ls -l /opt/llmjar/new-api-linux*; systemctl is-active llmjar-app'
   ```
3. 如果线上二进制、备份文件或服务状态和预期不一致，先停止部署，核对 `.bak*`、`journalctl -u llmjar-app` 和登录日志；确认合并基线后才能继续。
4. 替换二进制前必须保留当前文件为 `.bak-<用途>-<时间戳>`；涉及数据库或环境配置时先备份对应文件。
5. 只能部署从“已同步并合并后的源码”构建出的二进制。部署后必须验证二进制哈希、`/api/status` 和本次影响的关键页面/API。

## 更新代码

前端 `site/dist` 会在编译时嵌入 Go 二进制。当前生产机没有源码目录和 Go 工具链，因此正确流程是：**本地先构建前端，再交叉编译 Linux 二进制，上传后原子替换并重启服务**。

```bash
cd site && bun run build && cd ..
# 干净检出里 web/dist 只有占位文件；需要 /ops-legacy 时先构建它：
# (cd web && bun install --frozen-lockfile && bun run build)

# macOS / Linux；Windows PowerShell 需分别设置 GOOS、GOARCH、CGO_ENABLED
GOOS=linux GOARCH=amd64 CGO_ENABLED=0 \
  go build -o /tmp/new-api-linux .

# 上传到生产服务器（使用部署密钥）
scp /tmp/new-api-linux <SERVER>:/opt/llmjar/new-api-linux.new

# 先核对远端 .new 文件 sha256 与本地构建产物一致，再替换
ssh <SERVER> '
  set -e
  cd /opt/llmjar
  cp -p new-api-linux "new-api-linux.bak-$(date +%Y%m%d-%H%M%S)"
  chown llmjar:llmjar new-api-linux.new
  chmod 0755 new-api-linux.new
  mv -fT new-api-linux.new new-api-linux
  systemctl restart llmjar-app
  systemctl is-active llmjar-app
'
```

部署后验证：

```bash
curl -s https://llmjar.com/api/marketplace/leaderboard/models?range=24h
curl -s https://llmjar.com/leaderboard | sha256sum
```

第一个命令应返回 `success:true`；第二个命令的哈希应与本地 `site/dist/index.html` 的哈希一致。仅重启服务不会更新前端，因为前端文件已经嵌入二进制。

## 数据库备份

在线热备已自动化：systemd 定时器每 6 小时执行一次 sqlite3 在线备份，
全程不停机、不锁库（sqlite3 backup API 逐页拷贝，写入方无感知）。
脚本、服务与定时器单元在仓库 `deploy/backup/` 下：

- `sqlite_backup.py`：备份到 `/opt/llmjar/backups/one-api.db.<时间戳>`，
  拷贝完成后先 `PRAGMA quick_check` 校验，通过才纳入轮转（保留 14 份，
  覆盖约 3.5 天历史），坏副本直接丢弃绝不动旧备份；副本已转回
  rollback-journal 单文件形态，可直接拷走恢复。
- `llmjar-backup.service` / `llmjar-backup.timer`：oneshot 服务 +
  6 小时定时器，低 I/O 优先级运行，systemd 保证不并发重入。

安装（首次或脚本更新后）：

```bash
ssh <SERVER> '
  set -e
  mkdir -p /opt/llmjar/backup /opt/llmjar/backups
  chown -R llmjar:llmjar /opt/llmjar/backups
'
scp deploy/backup/sqlite_backup.py <SERVER>:/opt/llmjar/backup/
scp deploy/backup/llmjar-backup.service deploy/backup/llmjar-backup.timer \
  <SERVER>:/tmp/
ssh <SERVER> '
  set -e
  mv /tmp/llmjar-backup.service /tmp/llmjar-backup.timer /etc/systemd/system/
  chown llmjar:llmjar /opt/llmjar/backup/sqlite_backup.py
  chmod 0755 /opt/llmjar/backup/sqlite_backup.py
  systemctl daemon-reload
  systemctl enable --now llmjar-backup.timer
  systemctl start llmjar-backup.service   # 立即验证一次
  journalctl -u llmjar-app-backup -n 5 --no-pager
  ls -l /opt/llmjar/backups/
'
```

验证与巡检：

```bash
ssh <SERVER> 'systemctl list-timers llmjar-backup.timer; journalctl -u llmjar-app-backup --since today --no-pager'
# 校验最新备份完整性
ssh <SERVER> 'python3 -c "import sqlite3,glob; db=sorted(glob.glob(\"/opt/llmjar/backups/one-api.db.2*\"))[-1]; print(sqlite3.connect(f\"file:{db}?mode=ro\",uri=True).execute(\"PRAGMA quick_check\").fetchone()[0])"'
```

恢复时先停服务，从 `/opt/llmjar/backups/` 选最新通过校验的副本替换
`one-api.db`，确认属主为 `llmjar:llmjar` 后启动，并核对关键表行数
（如 `users`、`channels`、`mp_requests`）与备份时间点的预期一致。

**替换前必须删除同目录的 `one-api.db-wal`、`one-api.db-shm`、`one-api.db-journal`**：
生产库运行在 WAL 模式，残留的旧 WAL 会在启动时被回放，把恢复的数据再改成
崩溃瞬间的状态。确认目录里没有 sidecar 后再启动。

脚本验收测试在 `deploy/backup/sqlite_backup_test.py`（模拟 4 线程并发
写入下执行备份，断言写入零中断、副本 `integrity_check` 通过、轮转正确），
本地运行：`python deploy/backup/sqlite_backup_test.py`。

## 内部网关

旧中转站网关已迁移到本机，通过 `127.0.0.1` 内部端口提供服务。具体拓扑和端口配置属于内部运维信息，不在公开文档中记录。

## 重要约束

- `MP_KEY_SECRET` 必须另行备份；丢失后所有卖家上游 Key 无法解密。
- `/etc/llmjar.env` 必须固定 `SESSION_SECRET`（以及可选的 `CRYPTO_SECRET`）。不设置时进程每次启动会生成新的 UUID，所有登录态会在重启/部署后失效。当前已写入持久随机值，需与 `MP_KEY_SECRET` 一起备份。
- 当前站点是 HTTPS：`ServerAddress=https://llmjar.com`。`/etc/llmjar.env` 中：
  - `SESSION_COOKIE_SECURE=true`
  - `SESSION_COOKIE_TRUSTED_URL=https://llmjar.com,https://www.llmjar.com`
- 证书续期检查：
  ```bash
  ssh <SERVER> \
    'certbot renew --dry-run && systemctl list-timers | grep certbot'
  ```
- Cloudflare 如果以后打开橙云代理，SSL/TLS 模式需要设为 **Full (strict)**；当前保持 DNS only。
- 支付与 SMTP 目前均未配置，充值、忘记密码入口保持关闭；各支付通道的启用方式与回调地址见「支付与邮件通知」一节。
- 生产机安全组只需放行 22、80、443；不要对公网开放 3000，nginx 已负责反代。

## 支付与邮件通知

以下配置全部为数据库 options（管理后台系统设置维护），**不在** `/etc/llmjar.env`；改动后无需重启，
但修改前建议先备份 `one-api.db` 的 `options` 表。当前生产的真实状态：**全部未配置**，
因此买家充值、忘记密码/邮件验证入口均保持关闭，本节是启用时的操作参考而非现状描述。

### 支付宝直充（当面付/电脑网站支付）

代码通道已内置（`controller/topup_alipay.go`，smartwalle/alipay v3 SDK）。启用需要：

| 配置键 | 说明 |
| --- | --- |
| `AlipayEnabled` | 总开关，true 后前台出现支付宝充值入口 |
| `AlipayAppId` | 支付宝开放平台应用 AppID |
| `AlipayPrivateKey` | 应用私钥（RSA2 应用私钥，**属于高危秘钥，改动同 `MP_KEY_SECRET` 级别管理**） |
| `AlipayPublicKey` | 支付宝公钥（用于验签回调） |
| `AlipaySandbox` | 沙箱开关；生产必须 false（SDK 以 `!AlipaySandbox` 决定正式环境） |
| `AlipayMinTopUp` | 单笔最低充值金额，默认 1 |

- 支付下单：`POST /api/user/alipay/pay`；异步通知回调在支付宝开放平台应用里配置为
  `<ServerAddress>/api/alipay/notify`（即 `https://llmjar.com/api/alipay/notify`）。
- 结算以 `AlipayNotify` 回调为准，浏览器回跳的状态查询只加速展示，不作为入账依据；
  回调验签失败或订单金额不符都不会入账，排查先看 `journalctl -u llmjar-app` 中的支付日志。
- 另有易支付通道（`PayAddress` / `EpayId` / `EpayKey`），回调为 `<ServerAddress>/api/user/epay/notify`；
  与支付宝直充二选一即可，不要同时挂同一批订单来源。

### 邮件（SMTP 与异常通知）

SMTP 未配置时：注册/登录不需要邮箱验证码的入口保持可用，但忘记密码、邮箱绑定、
邮件验证相关入口全部隐藏或报错，这是预期行为而非缺陷。启用需要：

| 配置键 | 说明 |
| --- | --- |
| `SMTPServer` / `SMTPPort` | 中继主机与端口（默认 587） |
| `SMTPSSLEnabled` / `SMTPStartTLSEnabled` | 加密方式，按服务商要求二选一 |
| `SMTPAccount` / `SMTPToken` | 登录账号与授权码/密码 |
| `SMTPFrom` | 发件人地址（多数服务商要求与登录账号一致） |
| `SMTPInsecureSkipVerify` / `SMTPForceAuthLogin` | 证书跳过与强制 LOGIN 认证，仅老服务商需要 |

- 配置后务必用忘记密码或邮箱绑定流程发一封真实邮件验证；发信失败记录在 `journalctl -u llmjar-app`。
- **本系统目前没有独立的「异常邮件通知」通道**：支付异常、任务失败、巡检降级都写在
  服务日志（`journalctl -u llmjar-app`）与运营控制台内，不会主动发邮件。依赖邮件告警时需要
  在外部用 journalctl 关键字订阅或日志采集自行桥接，不要误以为配置 SMTP 后系统会自动告警。

## 零停机部署（socket 激活）

生产环境的监听端口由 systemd 持有，应用只负责 accept：`llmjar-app.socket`
监听 `127.0.0.1:3001`，`llmjar-app.service` 通过 `Requires=llmjar.socket` 获得
fd 3。重启服务时套接字保持打开，新连接在内核队列里等待新进程，不会出现
nginx 502；旧进程按 `SHUTDOWN_TIMEOUT_SECONDS`（默认 120 秒）排空在途请求。

应用侧读取 `LISTEN_FDS`/`LISTEN_PID`，没有该变量时回退到自行监听，本地开发
不受影响。首页 `/stats/events` 长连接在退出时由
`marketplace.ClosePublicEventStreams()` 主动断开，浏览器会自动重连。

日常部署：

1. 上传新二进制到 `/tmp/new-api-linux.new`，核对 sha256；
2. 备份当前二进制；
3. `mv` 新二进制到 `/opt/llmjar/new-api-linux`（运行中的进程仍持有旧 inode）；
4. `systemctl restart llmjar`；
5. 校验 `curl -s http://127.0.0.1:3001/api/status` 与线上页面哈希。

不要直接 `kill -9`：那会同时丢掉在途流式请求。
