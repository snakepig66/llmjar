/**
 * Seller caller blocklist for one listing.
 *
 * A seller can block an anonymous buyer code from being routed to this
 * listing; the code is the seller-scoped alias shown on records, so blocking
 * never exposes the buyer's real identity and does not affect other channels.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import {
  Button,
  CodeAssistant,
  ConfirmDialog,
  Empty,
  Input,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  useToast,
} from '@/ui'

import {
  addListingCallerBlock,
  isCallerNoteTooLong,
  isValidCallerCode,
  normalizeCallerCode,
  removeListingCallerBlock,
  sellerListingCallerBlocksQuery,
  type ListingCallerBlock,
} from './caller-blocks-api'
import { AsyncError, Field, Skeleton } from './components'
import { sellerErrorMessage } from './errors'

const page = copy.pages.sellerListingEdit.blocks

export interface CallerBlocksPanelProps {
  listingId: number
}

export function CallerBlocksPanel(props: CallerBlocksPanelProps) {
  const listingId = props.listingId
  const toast = useToast()
  const queryClient = useQueryClient()
  const [code, setCode] = useState('')
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<{ code?: string; note?: string }>({})
  const [deleteTarget, setDeleteTarget] = useState<ListingCallerBlock | null>(null)

  const blocks = useQuery(sellerListingCallerBlocksQuery(listingId))
  const queryKey = sellerListingCallerBlocksQuery(listingId).queryKey

  const add = useMutation({
    mutationFn: (input: { buyerCode: string; note: string }) =>
      addListingCallerBlock(listingId, input.buyerCode, input.note),
    onSuccess: async () => {
      setCode('')
      setNote('')
      setErrors({})
      toast.show({ title: page.form.success, tone: 'success' })
      await queryClient.invalidateQueries({ queryKey })
    },
    onError: (error) => {
      toast.show({ title: sellerErrorMessage(error), tone: 'error' })
    },
  })

  const remove = useMutation({
    mutationFn: (buyerCode: string) => removeListingCallerBlock(listingId, buyerCode),
    onSuccess: async () => {
      setDeleteTarget(null)
      toast.show({ title: page.confirm.success, tone: 'success' })
      await queryClient.invalidateQueries({ queryKey })
    },
    onError: (error) => {
      setDeleteTarget(null)
      toast.show({ title: sellerErrorMessage(error), tone: 'error' })
    },
  })

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (add.isPending) return
    const nextErrors: { code?: string; note?: string } = {}
    if (!isValidCallerCode(code)) nextErrors.code = page.form.codeInvalid
    if (isCallerNoteTooLong(note)) nextErrors.note = page.form.noteTooLong
    setErrors(nextErrors)
    if (nextErrors.code || nextErrors.note) return
    add.mutate({ buyerCode: normalizeCallerCode(code), note: note.trim() })
  }

  const rows = blocks.data ?? []

  return (
    <div className="space-y-5">
      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-[minmax(0,220px)_minmax(0,1fr)]">
          <Field
            label={page.form.code}
            htmlFor="caller-block-code"
            hint={page.form.codeHint}
            error={errors.code}
          >
            <Input
              id="caller-block-code"
              mono
              autoComplete="off"
              spellCheck={false}
              placeholder={page.form.codePlaceholder}
              value={code}
              invalid={Boolean(errors.code)}
              onChange={(event) => {
                setCode(event.target.value)
                setErrors((current) => ({ ...current, code: undefined }))
              }}
            />
          </Field>
          <Field
            label={page.form.note}
            htmlFor="caller-block-note"
            hint={page.form.noteHint}
            error={errors.note}
          >
            <Input
              id="caller-block-note"
              placeholder={page.form.notePlaceholder}
              value={note}
              invalid={Boolean(errors.note)}
              onChange={(event) => {
                setNote(event.target.value)
                setErrors((current) => ({ ...current, note: undefined }))
              }}
            />
          </Field>
        </div>
        <Button type="submit" size="sm" loading={add.isPending}>
          {add.isPending ? page.form.submitting : page.form.submit}
        </Button>
      </form>

      {blocks.isPending ? (
        <div
          role="status"
          aria-label={page.list.loading}
          aria-busy="true"
          className="space-y-2"
        >
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : blocks.isError ? (
        <AsyncError
          title={page.list.loadError}
          reason={sellerErrorMessage(blocks.error)}
          onRetry={() => void blocks.refetch()}
          retryLabel={page.list.retry}
        />
      ) : rows.length === 0 ? (
        <Empty
          title={page.list.emptyTitle}
          reason={page.list.emptyReason}
          next={page.list.emptyNext}
        />
      ) : (
        <div>
          <div className="mb-2 flex items-baseline justify-between gap-3">
            <h4 className="text-meta font-medium text-ink">{page.list.title}</h4>
            <span className="text-caption tabular-nums text-ink-3">
              {page.list.count(rows.length)}
            </span>
          </div>
          <Table minWidth={520} size="compact">
            <TableHead>
              <TableRow interactive={false}>
                <TableHeaderCell>{page.list.columns.code}</TableHeaderCell>
                <TableHeaderCell>{page.list.columns.note}</TableHeaderCell>
                <TableHeaderCell>{page.list.columns.createdAt}</TableHeaderCell>
                <TableHeaderCell>{page.list.columns.actions}</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((block) => (
                <TableRow key={block.id} interactive={false}>
                  <TableCell>
                    <CodeAssistant code={block.buyer_code} />
                  </TableCell>
                  <TableCell className="text-meta text-ink-2">
                    {block.note || (
                      <span className="text-ink-3">{page.list.noteEmpty}</span>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-meta text-ink-3">
                    {formatDateTime(block.created_at)}
                  </TableCell>
                  <TableCell>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-danger hover:bg-danger/10"
                      aria-label={page.list.removeLabel(block.buyer_code)}
                      onClick={() => setDeleteTarget(block)}
                    >
                      {page.list.remove}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        title={page.confirm.title(deleteTarget?.buyer_code ?? '')}
        description={page.confirm.lead}
        confirmLabel={page.confirm.confirm}
        loading={remove.isPending}
        onConfirm={() => {
          if (deleteTarget) remove.mutate(deleteTarget.buyer_code)
        }}
        onClose={() => {
          if (!remove.isPending) setDeleteTarget(null)
        }}
      />
    </div>
  )
}
