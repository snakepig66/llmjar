import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { z } from 'zod'

import { copy } from '@/copy'
import {
  batchUpdateChannelStatus,
  channelsQuery,
  createChannel,
  deleteChannel,
  testChannel,
  updateChannel,
  updateChannelStatus,
  type Channel,
  type ChannelInput,
} from '@/features/admin/channels-api'
import { ErrorBlock } from '@/features/admin/components'
import { cn } from '@/lib/cn'
import { formatDateTime } from '@/lib/time'
import {
  Button,
  Drawer,
  DropdownMenu,
  Empty,
  Input,
  PageHeader,
  Pagination,
  Skeleton,
  Switch,
  Tag,
  useToast,
} from '@/ui'
import { requireRootRole } from '@/app/routes/console/ops/-root-only'

const text = copy.pages.opsChannels

const channelsSearchSchema = z.object({
  page: z.number().optional().catch(1),
  filter: z.string().optional().catch(''),
  status: z.string().optional().catch(''),
  group: z.string().optional().catch(''),
})

export const Route = createFileRoute('/console/ops/channels')({
  beforeLoad: requireRootRole,
  validateSearch: (search) => channelsSearchSchema.parse(search),
  component: OpsChannelsPage,
})

// Mirrors common/constants.go: 1 enabled, 2 manually disabled, 3 auto-disabled.
const STATUS_ENABLED = 1
const STATUS_MANUAL_DISABLED = 2
const STATUS_AUTO_DISABLED = 3
const PAGE_SIZE = 20

// Channel type id -> display label. The upstream registry is numeric; only
// the common vendors need names in the ops UI, the rest render as #id.
const CHANNEL_TYPE_LABELS: Record<number, string> = {
  1: 'OpenAI',
  3: 'Azure OpenAI',
  5: 'OpenAI-Compatible',
  14: 'Anthropic Claude',
  24: 'Gemini',
  33: 'AWS Bedrock',
  40: 'Vertex AI',
  44: 'DeepSeek',
  47: 'xAI',
}

function channelTypeLabel(type: number): string {
  return CHANNEL_TYPE_LABELS[type] ?? `#${type}`
}

function statusMeta(status: number): { label: string; tone: 'success' | 'neutral' | 'danger' } {
  if (status === STATUS_ENABLED) return { label: text.statusEnabled, tone: 'success' }
  if (status === STATUS_AUTO_DISABLED) return { label: text.statusAutoDisabled, tone: 'danger' }
  return { label: text.statusDisabled, tone: 'neutral' }
}

function OpsChannelsPage() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const toast = useToast()
  const queryClient = useQueryClient()
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [editing, setEditing] = useState<number | 'new' | null>(null)

  const statusFilter = search.status === 'enabled' || search.status === 'disabled' ? search.status : undefined
  const listQuery = useQuery(
    channelsQuery({
      page: search.page ?? 1,
      pageSize: PAGE_SIZE,
      keyword: search.filter || undefined,
      status: statusFilter,
      group: search.group || undefined,
    }),
  )

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['admin', 'channels'] })

  const toggleStatus = useMutation({
    mutationFn: ({ id, status }: { id: number; status: number }) => updateChannelStatus(id, status),
    onSuccess: () => void invalidate(),
    onError: () => toast.show({ title: text.actionFailed, tone: 'error' }),
  })

  const removeChannel = useMutation({
    mutationFn: (id: number) => deleteChannel(id),
    onSuccess: () => void invalidate(),
    onError: () => toast.show({ title: text.actionFailed, tone: 'error' }),
  })

  const batchStatus = useMutation({
    mutationFn: ({ ids, status }: { ids: number[]; status: number }) => batchUpdateChannelStatus(ids, status),
    onSuccess: () => {
      setSelected(new Set())
      void invalidate()
    },
    onError: () => toast.show({ title: text.actionFailed, tone: 'error' }),
  })

  const items = listQuery.data?.items ?? []
  const total = listQuery.data?.total ?? 0
  const allChecked = items.length > 0 && items.every((row) => selected.has(row.id))

  const patchSearch = (patch: Record<string, string | number | undefined>) =>
    navigate({ search: (prev) => ({ ...prev, ...patch }) })

  return (
    <>
      <PageHeader title={text.title} lead={text.lead} />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label className="inline-flex cursor-pointer items-center gap-2 text-meta text-ink-2 select-none">
          <input
            type="checkbox"
            className="h-4 w-4 accent-brand"
            aria-label={text.selectAll}
            checked={allChecked}
            onChange={() => {
              setSelected(allChecked ? new Set() : new Set(items.map((row) => row.id)))
            }}
          />
          {text.selectAll}
        </label>
        <Input
          className="w-64"
          placeholder={text.filterKeyword}
          value={search.filter ?? ''}
          onChange={(event) => patchSearch({ filter: event.target.value, page: 1 })}
        />
        <select
          className="h-9 rounded-lg border border-line bg-surface px-2 text-meta text-ink"
          value={search.status ?? ''}
          onChange={(event) => patchSearch({ status: event.target.value, page: 1 })}
          aria-label={text.filterStatus}
        >
          <option value="">{text.statusAll}</option>
          <option value="enabled">{text.statusEnabled}</option>
          <option value="disabled">{text.statusDisabled}</option>
        </select>
        <Input
          className="w-32"
          placeholder={text.filterGroup}
          value={search.group ?? ''}
          onChange={(event) => patchSearch({ group: event.target.value, page: 1 })}
        />
        <div className="ml-auto flex items-center gap-2">
          {selected.size > 0 ? (
            <>
              <span className="text-meta text-ink-3">{text.selectedCount(selected.size)}</span>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => batchStatus.mutate({ ids: [...selected], status: STATUS_ENABLED })}
              >
                {text.batchEnable}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => batchStatus.mutate({ ids: [...selected], status: STATUS_MANUAL_DISABLED })}
              >
                {text.batchDisable}
              </Button>
            </>
          ) : null}
          <Button size="sm" onClick={() => setEditing('new')}>
            {text.create}
          </Button>
        </div>
      </div>

      {listQuery.isPending ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="rounded-2xl border border-line bg-surface p-5">
              <Skeleton className="h-5 w-32" />
              <Skeleton className="mt-2 h-3 w-20" />
              <div className="mt-4 grid grid-cols-3 gap-3">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
              </div>
              <Skeleton className="mt-4 h-8 w-full" />
            </div>
          ))}
        </div>
      ) : listQuery.isError ? (
        <ErrorBlock error={listQuery.error} onRetry={() => void listQuery.refetch()} />
      ) : items.length === 0 ? (
        <Empty reason={text.empty} />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {items.map((row) => (
            <ChannelCard
              key={row.id}
              row={row}
              selected={selected.has(row.id)}
              onSelect={(checked) => {
                setSelected((prev) => {
                  const next = new Set(prev)
                  if (checked) next.add(row.id)
                  else next.delete(row.id)
                  return next
                })
              }}
              toggling={toggleStatus.isPending && toggleStatus.variables?.id === row.id}
              onToggle={(next) =>
                toggleStatus.mutate({
                  id: row.id,
                  status: next ? STATUS_ENABLED : STATUS_MANUAL_DISABLED,
                })
              }
              onEdit={() => setEditing(row.id)}
              onDelete={() => {
                if (window.confirm(text.deleteConfirm(row.name))) removeChannel.mutate(row.id)
              }}
            />
          ))}
        </div>
      )}

      <Pagination
        page={search.page ?? 1}
        pageSize={PAGE_SIZE}
        total={total}
        onPageChange={(page) => patchSearch({ page })}
      />

      {editing !== null ? (
        <ChannelEditor
          id={editing}
          onClose={(saved) => {
            setEditing(null)
            if (saved) void invalidate()
          }}
        />
      ) : null}
    </>
  )
}

function ChannelCard({
  row,
  selected,
  onSelect,
  toggling,
  onToggle,
  onEdit,
  onDelete,
}: {
  row: Channel
  selected: boolean
  onSelect: (checked: boolean) => void
  toggling: boolean
  onToggle: (next: boolean) => void
  onEdit: () => void
  onDelete: () => void
}) {
  const toast = useToast()
  const [testing, setTesting] = useState(false)
  const meta = statusMeta(row.status)
  const enabled = row.status === STATUS_ENABLED
  const modelCount = row.models.split(',').filter(Boolean).length

  function runTest() {
    setTesting(true)
    testChannel(row.id)
      .then((result) => {
        if (result.success) {
          toast.show({ title: text.testOk, tone: 'success' })
        } else {
          toast.show({ title: `${text.testFailed}: ${result.message}`, tone: 'error' })
        }
      })
      .finally(() => setTesting(false))
  }

  return (
    <article
      data-testid="channel-card"
      data-state={selected ? 'selected' : undefined}
      className={cn(
        'flex min-w-0 flex-col rounded-2xl border border-line bg-surface p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-[transform,box-shadow,border-color] duration-200 hover:-translate-y-0.5 hover:border-brand/35 hover:shadow-[0_14px_34px_-14px_rgba(59,91,255,0.18)]',
        selected && 'border-brand ring-2 ring-brand/25',
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <input
            type="checkbox"
            className="mt-1 h-4 w-4 shrink-0 accent-brand"
            aria-label={`${text.selectRow} ${row.id}`}
            checked={selected}
            onChange={(event) => onSelect(event.target.checked)}
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="truncate text-title font-semibold leading-snug text-ink" title={row.name}>
                {row.name}
              </h3>
              <span className="text-caption tabular-nums text-ink-3">#{row.id}</span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <Tag tone="neutral">{channelTypeLabel(row.type)}</Tag>
              <Tag tone="neutral">{row.group || 'default'}</Tag>
              {row.remark ? <span className="truncate text-caption text-ink-3">{row.remark}</span> : null}
            </div>
          </div>
        </div>
        <Tag tone={meta.tone} dot>{meta.label}</Tag>
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 rounded-xl border border-line/60 bg-bg-soft/40 px-3.5 py-3 text-meta sm:grid-cols-3">
        <div>
          <dt className="text-caption text-ink-3">{text.fieldPriority}</dt>
          <dd className="mt-0.5 font-mono tabular-nums text-ink">{row.priority}</dd>
        </div>
        <div>
          <dt className="text-caption text-ink-3">{text.fieldWeight}</dt>
          <dd className="mt-0.5 font-mono tabular-nums text-ink">{row.weight}</dd>
        </div>
        <div>
          <dt className="text-caption text-ink-3">{text.colResponseTime}</dt>
          <dd className="mt-0.5 font-mono tabular-nums text-ink">
            {row.response_time > 0 ? `${(row.response_time / 1000).toFixed(1)}s` : '—'}
          </dd>
        </div>
        <div>
          <dt className="text-caption text-ink-3">{text.colModels}</dt>
          <dd className="mt-0.5 text-ink" title={row.models}>
            {modelCount} {text.modelsUnit}
          </dd>
        </div>
        <div className="col-span-2">
          <dt className="text-caption text-ink-3">{text.lastTested}</dt>
          <dd className="mt-0.5 tabular-nums text-ink">
            {row.test_time > 0 ? formatDateTime(row.test_time) : '—'}
          </dd>
        </div>
      </dl>

      <div className="mt-4 flex items-center justify-between gap-2 border-t border-line pt-3">
        <label className="inline-flex items-center gap-2 text-meta text-ink-2">
          <Switch
            checked={enabled}
            loading={toggling}
            onCheckedChange={onToggle}
            aria-label={enabled ? text.clickToDisable : text.clickToEnable}
          />
          <span>{enabled ? text.statusEnabled : meta.label}</span>
        </label>
        <DropdownMenu
          align="end"
          menuLabel={text.moreActions}
          items={[
            { key: 'test', label: testing ? text.testing : text.test, disabled: testing, onSelect: runTest },
            { key: 'edit', label: text.edit, onSelect: onEdit },
            { key: 'delete', label: text.delete, danger: true, onSelect: onDelete },
          ]}
          trigger={
            <Button variant="ghost" size="sm" className="rounded-full px-2.5" aria-label={text.moreActions}>
              ⋯
            </Button>
          }
        />
      </div>
    </article>
  )
}

// ---------------------------------------------------------------------------
// Editor drawer. Keys are write-only: the list endpoint never returns them,
// so editing starts from an empty field and a blank key keeps the stored one
// (the backend treats an empty key as unchanged).

function isValidJsonOrEmpty(raw: string): boolean {
  if (raw.trim() === '') return true
  try {
    JSON.parse(raw)
    return true
  } catch {
    return false
  }
}

function ChannelEditor({ id, onClose }: { id: number | 'new'; onClose: (saved: boolean) => void }) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const isNew = id === 'new'
  // The row data comes from the already-loaded list cache; keys are absent
  // there by design, everything else is fresh enough for an editor.
  const listRows = queryClient.getQueriesData<{ items: { id: number }[] }>({ queryKey: ['admin', 'channels'] })
  const row = isNew
    ? undefined
    : listRows.flatMap(([, data]) => data?.items ?? []).find((item) => item.id === id) as
        | Record<string, unknown>
        | undefined

  const [form, setForm] = useState<ChannelInput>(() => {
    if (isNew || !row) {
      return {
        type: 1, name: '', key: '', models: '', group: 'default',
        priority: 0, weight: 0, base_url: '', model_mapping: '',
        setting: '', remark: '', test_model: '',
      } as ChannelInput
    }
    return {
      id: id as number,
      type: Number(row.type ?? 1),
      name: String(row.name ?? ''),
      key: '',
      base_url: String(row.base_url ?? ''),
      models: String(row.models ?? ''),
      group: String(row.group ?? 'default'),
      model_mapping: String(row.model_mapping ?? ''),
      priority: Number(row.priority ?? 0),
      weight: Number(row.weight ?? 0),
      setting: String(row.setting ?? ''),
      remark: String(row.remark ?? ''),
    } as ChannelInput
  })
  const [jsonErrors, setJsonErrors] = useState<Record<string, boolean>>({})

  const save = useMutation({
    mutationFn: (payload: ChannelInput) => (isNew ? createChannel(payload) : updateChannel(payload)),
    onSuccess: () => onClose(true),
    onError: (err) => toast.show({ title: `${text.saveFailed}: ${err instanceof Error ? err.message : ''}`, tone: 'error' }),
  })

  const patch = (key: keyof ChannelInput, value: string | number) => {
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  const jsonField = (key: 'model_mapping' | 'setting', label: string) => (
    <label className="block" key={key}>
      <span className="text-meta text-ink-2">{label}</span>
      <textarea
        className={cn(
          'mt-1 w-full rounded-lg border bg-surface px-3 py-2 font-mono text-meta text-ink focus:border-brand focus:outline-none',
          jsonErrors[key] ? 'border-danger' : 'border-line',
        )}
        rows={4}
        value={String(form[key] ?? '')}
        onChange={(event) => {
          patch(key, event.target.value)
          setJsonErrors((prev) => ({ ...prev, [key]: !isValidJsonOrEmpty(event.target.value) }))
        }}
      />
      <span className="mt-0.5 block text-caption text-ink-3">{text.jsonHint}</span>
      {jsonErrors[key] ? <span className="mt-0.5 block text-caption text-danger">{text.invalidJson}</span> : null}
    </label>
  )

  return (
    <Drawer open onOpenChange={(open) => { if (!open) onClose(false) }} title={isNew ? text.createTitle : text.editTitle}>
      <div className="space-y-4">
        <label className="block">
          <span className="text-meta text-ink-2">{text.fieldType}</span>
          <select
            className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-meta text-ink"
            value={form.type}
            onChange={(event) => patch('type', Number(event.target.value))}
          >
            {Object.entries(CHANNEL_TYPE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>

        <label className="block">
          <span className="text-meta text-ink-2">{text.fieldName}</span>
          <Input className="mt-1" value={form.name} onChange={(event) => patch('name', event.target.value)} />
        </label>

        <label className="block">
          <span className="text-meta text-ink-2">{text.fieldKey}</span>
          <textarea
            className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-meta text-ink focus:border-brand focus:outline-none"
            rows={3}
            value={form.key}
            onChange={(event) => patch('key', event.target.value)}
          />
          <span className="mt-0.5 block text-caption text-ink-3">{isNew ? text.keyHintCreate : text.keyHintEdit}</span>
        </label>

        <label className="block">
          <span className="text-meta text-ink-2">{text.fieldBaseUrl}</span>
          <Input className="mt-1" value={form.base_url ?? ''} onChange={(event) => patch('base_url', event.target.value)} />
        </label>

        <label className="block">
          <span className="text-meta text-ink-2">{text.fieldModels}</span>
          <textarea
            className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-meta text-ink focus:border-brand focus:outline-none"
            rows={3}
            value={form.models}
            onChange={(event) => patch('models', event.target.value)}
          />
          <span className="mt-0.5 block text-caption text-ink-3">{text.modelsHint}</span>
        </label>

        <label className="block">
          <span className="text-meta text-ink-2">{text.fieldGroup}</span>
          <Input className="mt-1" value={form.group} onChange={(event) => patch('group', event.target.value)} />
        </label>

        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="text-meta text-ink-2">{text.fieldPriority}</span>
            <Input className="mt-1" type="number" value={String(form.priority)} onChange={(event) => patch('priority', Number(event.target.value) || 0)} />
          </label>
          <label className="block">
            <span className="text-meta text-ink-2">{text.fieldWeight}</span>
            <Input className="mt-1" type="number" value={String(form.weight)} onChange={(event) => patch('weight', Number(event.target.value) || 0)} />
          </label>
        </div>

        {jsonField('model_mapping', text.fieldModelMapping)}
        {jsonField('setting', text.fieldSetting)}

        <label className="block">
          <span className="text-meta text-ink-2">{text.fieldRemark}</span>
          <Input className="mt-1" value={form.remark ?? ''} onChange={(event) => patch('remark', event.target.value)} />
        </label>

        <div className="flex justify-end gap-3 pt-2">
          <Button variant="secondary" onClick={() => onClose(false)}>{copy.common.cancel}</Button>
          <Button
            disabled={save.isPending || form.name.trim() === '' || Object.values(jsonErrors).some(Boolean)}
            onClick={() => {
              const payload = { ...form }
              if (!isNew && payload.key.trim() === '') {
                // An empty key means unchanged on the backend update path.
                payload.key = ''
              }
              save.mutate(payload)
            }}
          >
            {save.isPending ? copy.common.saving : copy.common.save}
          </Button>
        </div>
      </div>
    </Drawer>
  )
}
