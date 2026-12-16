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
  type ChannelInput,
} from '@/features/admin/channels-api'
import { ErrorBlock, TableSkeleton } from '@/features/admin/components'
import { cn } from '@/lib/cn'
import {
  Button,
  Drawer,
  Empty,
  Input,
  PageHeader,
  Pagination,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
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
        <TableSkeleton rows={8} />
      ) : listQuery.isError ? (
        <ErrorBlock error={listQuery.error} onRetry={() => void listQuery.refetch()} />
      ) : items.length === 0 ? (
        <Empty reason={text.empty} />
      ) : (
        <div className="glass overflow-x-auto">
          <Table>
            <TableHead>
              <TableRow>
                <TableHeaderCell className="w-8">
                  <input
                    type="checkbox"
                    aria-label={text.selectAll}
                    checked={allChecked}
                    onChange={() => {
                      setSelected(allChecked ? new Set() : new Set(items.map((row) => row.id)))
                    }}
                  />
                </TableHeaderCell>
                <TableHeaderCell>{text.colId}</TableHeaderCell>
                <TableHeaderCell>{text.colName}</TableHeaderCell>
                <TableHeaderCell>{text.colType}</TableHeaderCell>
                <TableHeaderCell>{text.colStatus}</TableHeaderCell>
                <TableHeaderCell>{text.colGroup}</TableHeaderCell>
                <TableHeaderCell>{text.colModels}</TableHeaderCell>
                <TableHeaderCell numeric>{text.colResponseTime}</TableHeaderCell>
                <TableHeaderCell>{text.colActions}</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {items.map((row) => {
                const meta = statusMeta(row.status)
                const enabled = row.status === STATUS_ENABLED
                return (
                  <TableRow key={row.id}>
                    <TableCell>
                      <input
                        type="checkbox"
                        aria-label={`${text.selectRow} ${row.id}`}
                        checked={selected.has(row.id)}
                        onChange={() => {
                          setSelected((prev) => {
                            const next = new Set(prev)
                            if (next.has(row.id)) next.delete(row.id)
                            else next.add(row.id)
                            return next
                          })
                        }}
                      />
                    </TableCell>
                    <TableCell numeric className="tabular-nums">{row.id}</TableCell>
                    <TableCell>
                      <span className="font-medium text-ink">{row.name}</span>
                      {row.remark ? <span className="ml-1 text-caption text-ink-3">{row.remark}</span> : null}
                    </TableCell>
                    <TableCell>
                      <Tag tone="neutral">{channelTypeLabel(row.type)}</Tag>
                    </TableCell>
                    <TableCell>
                      <button
                        type="button"
                        className="text-left"
                        title={enabled ? text.clickToDisable : text.clickToEnable}
                        onClick={() =>
                          toggleStatus.mutate({
                            id: row.id,
                            status: enabled ? STATUS_MANUAL_DISABLED : STATUS_ENABLED,
                          })
                        }
                      >
                        <Tag tone={meta.tone}>{meta.label}</Tag>
                      </button>
                    </TableCell>
                    <TableCell>{row.group || 'default'}</TableCell>
                    <TableCell>
                      <span className="block max-w-40 truncate text-meta text-ink-3" title={row.models}>
                        {row.models.split(',').filter(Boolean).length} {text.modelsUnit}
                      </span>
                    </TableCell>
                    <TableCell numeric className="tabular-nums">
                      {row.response_time > 0 ? `${(row.response_time / 1000).toFixed(1)}s` : '—'}
                    </TableCell>
                    <TableCell>
                      <span className="flex items-center gap-2">
                        <TestButton id={row.id} />
                        <button type="button" className="text-meta text-brand-ink hover:underline" onClick={() => setEditing(row.id)}>
                          {text.edit}
                        </button>
                        <button
                          type="button"
                          className="text-meta text-danger hover:underline"
                          onClick={() => {
                            if (window.confirm(text.deleteConfirm(row.name))) removeChannel.mutate(row.id)
                          }}
                        >
                          {text.delete}
                        </button>
                      </span>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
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

function TestButton({ id }: { id: number }) {
  const toast = useToast()
  const [testing, setTesting] = useState(false)
  return (
    <button
      type="button"
      disabled={testing}
      className="text-meta text-brand-ink hover:underline disabled:opacity-50"
      onClick={() => {
        setTesting(true)
        testChannel(id)
          .then((result) => {
            if (result.success) {
              toast.show({ title: text.testOk, tone: 'success' })
            } else {
              toast.show({ title: `${text.testFailed}: ${result.message}`, tone: 'error' })
            }
          })
          .finally(() => setTesting(false))
      }}
    >
      {testing ? text.testing : text.test}
    </button>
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
