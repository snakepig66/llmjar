import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'

import { copy } from '@/copy'
import { capabilitiesOf, capabilityLabel } from '@/features/market/capabilities'
import { plazaModelsQuery, type PlazaModel } from '@/features/market/api'
import { QueryError } from '@/features/market/query-error'
import { cn } from '@/lib/cn'
import {
  Button,
  Empty,
  PageContainer,
  PageHeader,
  Select,
  Skeleton,
  Switch,
  Tag,
} from '@/ui'

import { usePlaygroundChat } from './use-playground-chat'

const page = copy.pages.playground

/**
 * The playground calls /pg/chat/completions, so embedding/rerank-only plaza
 * models are not offered. Models without capability metadata stay listed
 * (the backend may predate tags), and any chat-capable model is kept.
 */
function chatModelsOf(items: PlazaModel[]): PlazaModel[] {
  return items.filter((item) => {
    const caps = item.capabilities
    if (!caps || caps.length === 0) return true
    return caps.includes('text')
  })
}

function selectedModelOf(items: PlazaModel[], preferred: string): string {
  if (items.some((item) => item.model === preferred)) return preferred
  return items[0]?.model ?? ''
}

export function PlaygroundPage() {
  const models = useQuery(plazaModelsQuery())
  const chat = usePlaygroundChat()
  const [model, setModel] = useState('')
  const [streaming, setStreaming] = useState(true)

  const items = chatModelsOf(models.data ?? [])
  const selectedModel = selectedModelOf(items, model)
  const selectedMeta = items.find((item) => item.model === selectedModel)
  const capabilities = selectedMeta
    ? capabilitiesOf(selectedMeta.model, selectedMeta.capabilities)
    : []

  function clearConversation() {
    chat.clear()
  }

  function startNewConversation() {
    chat.reset()
    setModel('')
  }

  return (
    <PageContainer className="py-12 sm:py-16">
      <PageHeader
        title={page.title}
        lead={page.lead}
        actions={
          <Button variant="secondary" onClick={startNewConversation}>
            {page.newChat}
          </Button>
        }
      />

      <div className="mt-8 grid gap-6 lg:grid-cols-[320px_minmax(0,1fr)] lg:items-start">
        <aside className="glass space-y-4 p-5 lg:sticky lg:top-24">
          <div>
            <h2 className="text-title font-semibold text-ink">{page.modelLabel}</h2>
            <p className="mt-1 text-meta text-ink-3">{page.modelHint}</p>
          </div>

          {models.isPending ? (
            <div aria-busy="true" role="status">
              <Skeleton className="h-12 w-full" />
              <span className="sr-only">{page.modelLoading}</span>
            </div>
          ) : models.isError ? (
            <QueryError
              title={page.modelError.title}
              reason={page.modelError.reason}
              onRetry={() => void models.refetch()}
              retrying={models.isFetching}
            />
          ) : items.length === 0 ? (
            <Empty
              title={page.modelEmpty.title}
              reason={page.modelEmpty.reason}
              next={page.modelEmpty.next}
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  loading={models.isFetching}
                  onClick={() => void models.refetch()}
                >
                  {page.refreshModels}
                </Button>
              }
            />
          ) : (
            <Select
              aria-label={page.modelLabel}
              value={selectedModel}
              onChange={(event) => {
                setModel(event.target.value)
                chat.clearError()
              }}
              disabled={chat.sending}
              placeholder={page.modelPlaceholder}
              options={items.map((item) => ({ value: item.model, label: item.model }))}
            />
          )}

          {capabilities.length > 0 ? (
            <div className="flex flex-wrap gap-1" aria-label="模型能力">
              {capabilities.map((cap) => (
                <Tag key={cap}>{capabilityLabel(cap)}</Tag>
              ))}
            </div>
          ) : null}

          <div className="border-t border-line pt-4">
            <Switch
              id="playground-streaming"
              checked={streaming}
              onCheckedChange={(next) => {
                setStreaming(next)
                chat.clearError()
              }}
              disabled={chat.sending}
              label={page.streamingLabel}
              description={page.streamingHint}
            />
          </div>

          <div className="border-t border-line pt-4">
            <h3 className="text-meta font-medium text-ink">{page.billingTitle}</h3>
            <p className="mt-1 text-meta leading-5 text-ink-3">{page.billingNote}</p>
            <Link
              to="/console/wallet"
              className="mt-2 inline-block text-meta text-brand underline-offset-4 hover:underline"
            >
              {page.walletLink}
            </Link>
          </div>
        </aside>

        <section className="glass flex min-h-[520px] flex-col p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-4">
            <h2 className="text-title font-semibold text-ink">
              {selectedModel || page.title}
            </h2>
            <Button
              variant="ghost"
              size="sm"
              disabled={!chat.sending && chat.messages.length === 0}
              onClick={clearConversation}
            >
              {page.clear}
            </Button>
          </div>

          <div className="mt-4 flex-1 space-y-3" aria-live="polite">
            {chat.messages.length === 0 && !chat.sending ? (
              <div className="glass-inset px-4 py-6">
                <p className="text-title font-semibold text-ink">{page.emptyTitle}</p>
                <p className="mt-2 max-w-xl text-meta leading-6 text-ink-3">
                  {page.emptyHint}
                </p>
              </div>
            ) : (
              <>
                {chat.messages.map((message, index) => (
                  <div
                    key={`${message.role}-${index}`}
                    className={cn(
                      'rounded-lg px-3.5 py-3',
                      message.role === 'user'
                        ? 'ml-auto max-w-[85%] bg-brand-soft/60'
                        : 'max-w-[92%] border border-line bg-surface',
                    )}
                  >
                    <div className="text-caption text-ink-3">
                      {message.role === 'user' ? page.you : selectedModel}
                    </div>
                    <div className="mt-1 whitespace-pre-wrap break-words text-body leading-6 text-ink">
                      {message.content}
                    </div>
                  </div>
                ))}

                {chat.sending ? (
                  <div
                    role="status"
                    aria-busy="true"
                    className="max-w-[92%] rounded-lg border border-line bg-surface px-3.5 py-3"
                  >
                    <div className="flex items-center justify-between gap-3 text-caption text-ink-3">
                      <span>{selectedModel}</span>
                      {chat.draft ? <span>{page.streamingStatus}</span> : null}
                    </div>
                    {chat.draft ? (
                      <div className="mt-1 whitespace-pre-wrap break-words text-body leading-6 text-ink">
                        {chat.draft}
                        <span
                          aria-hidden="true"
                          className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-brand/70 align-middle"
                        />
                      </div>
                    ) : (
                      <p className="mt-1 text-meta text-ink-3">{page.generating}</p>
                    )}
                  </div>
                ) : null}
              </>
            )}
          </div>

          {chat.error ? (
            <p
              role="alert"
              className="mt-3 rounded-md bg-danger/10 px-3 py-2 text-meta leading-5 text-danger"
            >
              {chat.error}
            </p>
          ) : null}

          <form
            className="mt-4 flex flex-col gap-2 border-t border-line pt-4 sm:flex-row sm:items-end"
            onSubmit={(event) => {
              event.preventDefault()
              void chat.send(selectedModel, streaming)
            }}
          >
            <textarea
              aria-label={page.inputAria}
              rows={2}
              value={chat.input}
              placeholder={page.inputPlaceholder}
              onChange={(event) => chat.setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  void chat.send(selectedModel, streaming)
                }
              }}
              className="min-h-[52px] flex-1 resize-none rounded-md border border-line-strong bg-surface/85 px-3 py-2 text-body leading-6 text-ink placeholder:text-ink-3 focus:border-brand/60 focus:bg-surface focus:outline-none focus:ring-[3px] focus:ring-brand/20"
            />
            {chat.sending ? (
              <Button
                type="button"
                variant="secondary"
                className="shrink-0"
                onClick={chat.stop}
              >
                {page.stop}
              </Button>
            ) : null}
            <Button
              type="submit"
              className="shrink-0"
              loading={chat.sending}
              disabled={!chat.input.trim() || chat.sending || !selectedModel}
            >
              {chat.sending ? page.sending : page.send}
            </Button>
          </form>
        </section>
      </div>
    </PageContainer>
  )
}
