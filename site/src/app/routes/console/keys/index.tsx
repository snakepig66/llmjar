import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import {
  Button,
  CopyButton,
  Empty,
  PageHeader,
} from '@/ui'

import { consoleKeysQuery } from '@/features/console/api'
import { CreateKeyDialog } from '@/features/console/components/CreateKeyDialog'
import { ErrorBlock, PageSkeleton } from '@/features/console/components/DataState'
import { KeyCard } from '@/features/console/components/KeyCard'
import { KeysBatchBar } from '@/features/console/components/KeysBatchBar'
import { Notice } from '@/features/console/components/form'
import { soonestExpiringKey } from '@/features/console/key-expiry'
import { currentBaseUrl } from '@/features/market/url'

export const Route = createFileRoute('/console/keys/')({
  // The explicit optional return type keeps `create` optional for navigation;
  // an inferred `1 | undefined` type would make the search object required in
  // every Link to this page.
  validateSearch: (search: Record<string, unknown>): { create?: 1 } => ({
    // Deep link from the overview and empty states: /console/keys?create=1
    // opens the creation dialog directly instead of making the user click twice.
    create: search.create === 1 || search.create === '1' || search.create === true ? 1 : undefined,
  }),
  component: KeysPage,
})

const page = copy.pages.consoleKeys

export function KeysPage() {
  const keys = useQuery(consoleKeysQuery())
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { create } = Route.useSearch()
  const [wizardOpen, setWizardOpen] = useState(false)
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<number>>(() => new Set<number>())

  useEffect(() => {
    if (create !== 1) return
    setWizardOpen(true)
    // Strip the param so a refresh or back-navigation does not reopen the dialog.
    void navigate({ to: '/console/keys', search: {}, replace: true })
  }, [create, navigate])

  // A single-row delete or a refresh can remove tokens; drop stale ids so the
  // batch toolbar only ever acts on rows the list still shows.
  useEffect(() => {
    if (!keys.data) return
    setSelectedIds((current) => {
      if (current.size === 0) return current
      const available = new Set(keys.data.map((item) => item.token.id))
      const next = new Set([...current].filter((id) => available.has(id)))
      return next.size === current.size ? current : next
    })
  }, [keys.data])

  function handleCreated() {
    void queryClient.invalidateQueries({ queryKey: ['console', 'keys'] })
  }

  function openDetail(tokenId: number) {
    void navigate({ to: '/console/keys/$id', params: { id: String(tokenId) } })
  }

  function toggleSelected(id: number, next: boolean) {
    setSelectedIds((current) => {
      const set = new Set(current)
      if (next) set.add(id)
      else set.delete(id)
      return set
    })
  }

  const expiring = keys.data ? soonestExpiringKey(keys.data) : null

  return (
    <>
      <PageHeader
        title={page.title}
        lead={page.lead}
        actions={
          <Button size="sm" onClick={() => setWizardOpen(true)}>
            {page.create}
          </Button>
        }
      />

      <ApiAddressCard />

      {keys.isPending ? (
        <div className="mt-6">
          <PageSkeleton />
        </div>
      ) : keys.isError ? (
        <ErrorBlock
          className="mt-6"
          error={keys.error}
          onRetry={() => void keys.refetch()}
        />
      ) : keys.data.length === 0 ? (
        <Empty
          className="mt-6"
          title={page.empty.title}
          reason={page.empty.reason}
          next={page.empty.next}
          action={<Button onClick={() => setWizardOpen(true)}>{page.create}</Button>}
        />
      ) : (
        <>
          {expiring ? (
            <Notice className="mt-6" tone="warning" title={page.expirySoon.title}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {page.expirySoon.body(
                    expiring.token.name || copy.pages.consoleShared.none,
                    formatDateTime(expiring.token.expired_time),
                  )}
                </span>
                <Link
                  to="/console/keys/$id"
                  params={{ id: String(expiring.token.id) }}
                  className="shrink-0 font-medium underline underline-offset-2"
                >
                  {page.expirySoon.action}
                </Link>
              </div>
            </Notice>
          ) : null}

          <KeysBatchBar
            items={keys.data}
            selectedIds={selectedIds}
            onSelectionChange={setSelectedIds}
          />

          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {keys.data.map((item) => (
              <KeyCard
                key={item.token.id}
                item={item}
                selected={selectedIds.has(item.token.id)}
                onSelectedChange={(next) => toggleSelected(item.token.id, next)}
              />
            ))}
          </div>
        </>
      )}

      <CreateKeyDialog
        open={wizardOpen}
        onOpenChange={setWizardOpen}
        onCreated={handleCreated}
        onOpenDetail={openDetail}
      />
    </>
  )
}

function ApiAddressCard() {
  const baseUrl = `${currentBaseUrl()}/v1`

  return (
    <div className="mt-6 rounded-xl border border-line bg-surface p-4 sm:p-5 shadow-xs">
      <div className="flex items-center gap-2 font-semibold text-title text-ink">
        <svg
          className="h-4 w-4 text-brand"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
          <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
        </svg>
        <span>API 地址</span>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2.5">
        <span className="text-meta font-medium text-ink-2">主地址</span>
        <code className="rounded-md border border-line bg-bg px-2.5 py-1 font-mono text-meta text-ink tabular-nums selection:bg-brand/20">
          {baseUrl}
        </code>
        <CopyButton
          text={baseUrl}
          label="复制"
          toast="已复制 API 地址"
          className="h-7 px-2.5 text-caption"
        />
      </div>
      <p className="mt-2 text-caption text-ink-3">
        每把密钥可以单独设额度、到期时间和可用模型。
      </p>
    </div>
  )
}
