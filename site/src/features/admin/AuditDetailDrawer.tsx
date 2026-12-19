/**
 * 审计日志 · 详情抽屉。
 *
 * 只展示审计行里已有的元数据：用 React 文本节点渲染 JSON metadata，不经过
 * innerHTML；令牌指纹始终脱敏；请求体/凭据本就不在审计表中。用户可复制
 * 请求 ID 与事件 ID 便于与后端日志对照排查。
 */

import type { ReactNode } from 'react'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import { CopyButton, Drawer, Tag } from '@/ui'

import {
  auditAction,
  auditFailureReason,
  auditMethod,
  auditRoute,
  auditStatus,
  formatAuditOther,
  hasAuditMetadata,
  maskTokenRef,
  type AuditLogRow,
} from './audit-api'
import {
  auditAuthMethodLabel,
  auditCategoryLabel,
  auditCategoryTone,
  auditFailureReasonLabel,
  auditResultLabel,
  auditRoleLabel,
} from './audit-labels'

const page = copy.pages.adminAudit
const fields = page.drawer.fields

function Info(props: { label: string; value: ReactNode; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-caption text-ink-3">{props.label}</dt>
      <dd
        className={
          props.mono
            ? 'mt-0.5 break-all font-mono text-meta leading-5 text-ink'
            : 'mt-0.5 break-all text-meta leading-5 text-ink'
        }
      >
        {props.value}
      </dd>
    </div>
  )
}

export interface AuditDetailDrawerProps {
  log: AuditLogRow | null
  onClose: () => void
}

export function AuditDetailDrawer(props: AuditDetailDrawerProps) {
  const log = props.log
  if (!log) return null

  const action = auditAction(log)
  const actionText = action === 'generic' ? page.genericAction : action
  const route = auditRoute(log)
  const method = auditMethod(log)
  const status = auditStatus(log)
  const failureReason = auditFailureReason(log)
  const failureText = auditFailureReasonLabel(failureReason)
  const actor = log.username.trim() || (log.user_id > 0 ? `#${log.user_id}` : '')
  const metadataText = hasAuditMetadata(log) ? formatAuditOther(log.other) : ''

  return (
    <Drawer
      open
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={page.drawer.title}
      description={page.drawer.description}
      width="lg"
    >
      <div className="space-y-7">
        <section>
          <h3 className="border-b border-line pb-1.5 text-meta font-medium text-ink">
            {page.drawer.basic}
          </h3>
          <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
            <Info label={fields.time} value={formatDateTime(log.created_at)} mono />
            <Info label={fields.user} value={actor || page.drawer.none} />
            <Info label={fields.role} value={auditRoleLabel(log.actor_role)} />
            <Info
              label={fields.category}
              value={
                <Tag tone={auditCategoryTone(log.category)}>{auditCategoryLabel(log.category)}</Tag>
              }
            />
            <Info label={fields.action} value={actionText || page.drawer.none} mono />
            <Info label={fields.route} value={route || page.drawer.none} mono />
            <Info label={fields.method} value={method || page.drawer.none} mono />
            <Info
              label={fields.status}
              value={
                <span className={status >= 400 ? 'text-danger' : undefined}>
                  {status || page.drawer.none}
                </span>
              }
              mono
            />
            <Info
              label={fields.result}
              value={
                <Tag tone={log.success ? 'success' : 'danger'} dot>
                  {auditResultLabel(log.success)}
                </Tag>
              }
            />
            <Info label={fields.authMethod} value={auditAuthMethodLabel(log.auth_method)} />
            <Info label={fields.ip} value={log.ip || page.drawer.none} mono />
            <Info
              label={fields.tokenRef}
              value={
                log.token_ref ? (
                  <span title={page.drawer.maskHint} className="font-mono">
                    {maskTokenRef(log.token_ref)}
                  </span>
                ) : (
                  page.drawer.none
                )
              }
              mono
            />
            <div className="min-w-0 sm:col-span-2">
              <dt className="text-caption text-ink-3">{fields.requestId}</dt>
              <dd className="mt-0.5 flex items-center gap-1">
                <span className="min-w-0 truncate font-mono text-meta text-ink">
                  {log.request_id || page.drawer.none}
                </span>
                {log.request_id ? (
                  <CopyButton
                    variant="icon"
                    text={log.request_id}
                    label={page.drawer.copyRequestId}
                  />
                ) : null}
              </dd>
            </div>
            <div className="min-w-0 sm:col-span-2">
              <dt className="text-caption text-ink-3">{fields.eventId}</dt>
              <dd className="mt-0.5 flex items-center gap-1">
                <span className="min-w-0 truncate font-mono text-meta text-ink">
                  {log.event_id || page.drawer.none}
                </span>
                {log.event_id ? (
                  <CopyButton
                    variant="icon"
                    text={log.event_id}
                    label={page.drawer.copyEventId}
                  />
                ) : null}
              </dd>
            </div>
            {failureText ? (
              <Info label={fields.failureReason} value={failureText} />
            ) : null}
            <div className="min-w-0 sm:col-span-2">
              <dt className="text-caption text-ink-3">{fields.content}</dt>
              <dd className="mt-0.5 whitespace-pre-wrap break-words text-meta leading-5 text-ink">
                {log.content || page.drawer.none}
              </dd>
            </div>
            {log.user_agent ? (
              <div className="min-w-0 sm:col-span-2">
                <dt className="text-caption text-ink-3">{fields.userAgent}</dt>
                <dd className="mt-0.5 break-all font-mono text-caption leading-5 text-ink-2">
                  {log.user_agent}
                </dd>
              </div>
            ) : null}
          </dl>
        </section>

        <section>
          <h3 className="border-b border-line pb-1.5 text-meta font-medium text-ink">
            {page.drawer.metadata}
          </h3>
          {metadataText ? (
            <pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-line bg-surface/70 p-3 font-mono text-caption leading-relaxed text-ink">
              {metadataText}
            </pre>
          ) : (
            <p className="mt-3 text-meta text-ink-3">{page.drawer.metadataEmpty}</p>
          )}
        </section>
      </div>
    </Drawer>
  )
}
