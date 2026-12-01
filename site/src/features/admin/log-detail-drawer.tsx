import { useQuery } from '@tanstack/react-query'

import { api } from '@/lib/api'
import { formatYuan } from '@/lib/money'
import { formatDateTime } from '@/lib/time'
import { CopyButton, Drawer, Tag } from '@/ui'

import type { AdminLog } from './logs-api'

interface PayloadLog {
  request_body?: string
  response_body?: string
  request_truncated?: boolean
  response_truncated?: boolean
}

function formatPayloadText(value: string | undefined): string {
  const text = value || ''
  const trimmed = text.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return text
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2)
  } catch {
    return text
  }
}

function compactId(id: string): string {
  if (!id) return '—'
  return id.length > 18 ? `…${id.slice(-16)}` : id
}

function Info(props: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-caption text-ink-3">{props.label}</dt>
      <dd className={props.mono ? 'mt-0.5 font-mono text-meta text-ink break-all' : 'mt-0.5 text-meta text-ink break-all'}>
        {props.value}
      </dd>
    </div>
  )
}

export function AdminLogDetailDrawer(props: {
  log: AdminLog | null
  onClose: () => void
}) {
  const log = props.log
  const payload = useQuery({
    queryKey: ['admin', 'payload-log', log?.request_id],
    enabled: Boolean(log?.request_id),
    retry: false,
    queryFn: () =>
      api.get<PayloadLog>('/log/payload', {
        query: { request_id: log?.request_id ?? '' },
      }),
  })

  if (!log) return null

  const status = log.marketplace_status || 'success'

  return (
    <Drawer
      open
      onOpenChange={(open) => !open && props.onClose()}
      title="调用详情"
      description={log.request_id || `#${log.id}`}
      width="lg"
    >
      <div className="space-y-7">
        <section>
          <div className="flex items-center justify-between gap-3 border-b border-line pb-1.5">
            <h3 className="text-meta font-medium text-ink">明文日志</h3>
            {log.request_id ? <span className="font-mono text-caption text-ink-3">{compactId(log.request_id)}</span> : null}
          </div>
          {payload.isPending ? (
            <p className="mt-3 text-meta text-ink-3">正在读取明文日志…</p>
          ) : payload.isError || !payload.data ? (
            <p className="mt-3 text-meta text-ink-3">
              这条请求没有可用的明文日志；只记录开关开启后的 /v1 POST 中继请求，旧请求无法补录。
            </p>
          ) : (
            <div className="mt-3 space-y-4">
              <div>
                <div className="mb-1 text-caption font-medium text-ink-3">
                  请求明文{payload.data.request_truncated ? '（已截断）' : ''}
                </div>
                <pre className="max-h-72 overflow-auto rounded-lg border border-line bg-surface/70 p-3 font-mono text-caption leading-relaxed text-ink whitespace-pre-wrap break-all">
                  {formatPayloadText(payload.data.request_body) || '无内容'}
                </pre>
              </div>
              <div>
                <div className="mb-1 text-caption font-medium text-ink-3">
                  响应明文{payload.data.response_truncated ? '（已截断）' : ''}
                </div>
                <pre className="max-h-72 overflow-auto rounded-lg border border-line bg-surface/70 p-3 font-mono text-caption leading-relaxed text-ink whitespace-pre-wrap break-all">
                  {formatPayloadText(payload.data.response_body) || '无内容'}
                </pre>
              </div>
            </div>
          )}
        </section>

        <section>
          <h3 className="border-b border-line pb-1.5 text-meta font-medium text-ink">基本信息</h3>
          <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-3 text-meta sm:grid-cols-2">
            <div className="sm:col-span-2">
              <dt className="text-caption text-ink-3">请求 ID</dt>
              <dd className="mt-0.5 flex items-center gap-1">
                <span className="truncate font-mono text-meta text-ink">{log.request_id || '—'}</span>
                {log.request_id ? <CopyButton text={log.request_id} /> : null}
              </dd>
            </div>
            <Info label="时间" value={formatDateTime(log.created_at)} mono />
            <Info label="用户" value={log.username || `#${log.user_id}`} />
            <Info label="模型" value={log.model_name || '—'} mono />
            <Info label="令牌" value={log.token_name || '—'} />
            <Info
              label="渠道"
              value={log.channel_name ? `${log.channel_name} #${log.channel}` : `#${log.channel}`}
            />
            <Info label="分组" value={log.group || '—'} />
            <Info label="类型" value={log.is_stream ? '流式' : '非流式'} />
            <Info
              label="状态"
              value={<Tag tone={status === 'failed' ? 'danger' : 'success'}>{status === 'failed' ? '失败' : '消耗'}</Tag>}
            />
          </dl>
        </section>

        <section>
          <h3 className="border-b border-line pb-1.5 text-meta font-medium text-ink">Tokens 与费用</h3>
          <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-3 text-meta sm:grid-cols-3">
            <Info label="输入" value={log.prompt_tokens.toLocaleString()} mono />
            <Info label="输出" value={log.completion_tokens.toLocaleString()} mono />
            <Info label="缓存命中" value={log.cache_read_tokens.toLocaleString()} mono />
            <Info label="首字" value={log.first_token_ms > 0 ? `${(log.first_token_ms / 1000).toFixed(1)}s` : '—'} mono />
            <Info label="总耗时" value={log.latency_ms > 0 ? `${(log.latency_ms / 1000).toFixed(1)}s` : '—'} mono />
            <Info label="收益" value={formatYuan(log.seller_credit_micro)} mono />
          </dl>
        </section>


      </div>
    </Drawer>
  )
}
