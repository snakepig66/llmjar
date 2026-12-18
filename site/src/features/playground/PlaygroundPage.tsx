import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'

import { copy } from '@/copy'
import { capabilitiesOf, capabilityLabel } from '@/features/market/capabilities'
import { plazaModelsQuery, type PlazaModel } from '@/features/market/api'
import { QueryError } from '@/features/market/query-error'
import { ApiError } from '@/lib/api'
import { cn } from '@/lib/cn'
import {
  Button,
  Empty,
  PageContainer,
  PageHeader,
  Select,
  Skeleton,
  Tag,
} from '@/ui'

import { postPlaygroundChat, type PlaygroundMessage } from './api'

const page = copy.pages.playground

/**
 * The playground only calls /pg/chat/completions, so embedding/rerank-only
 * plaza models are not offered. Models without capability metadata stay listed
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
  const [model, setModel] = useState('')
  const [messages, setMessages] = useState<PlaygroundMessage[]>([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const items = chatModelsOf(models.data ?? [])
  const selectedModel = selectedModelOf(items, model)
  const selectedMeta = items.find((item) => item.model === selectedModel)
  const capabilities = selectedMeta
    ? capabilitiesOf(selectedMeta.model, selectedMeta.capabilities)
    : []

  async function send() {
    const text = input.trim()
    if (!text || sending) return
    if (!selectedModel) {
      setError(page.missingModel)
      return
    }
    const next: PlaygroundMessage[] = [...messages, { role: 'user', content: text }]
    setMessages(next)
    setInput('')
    setSending(true)
    setError(null)
    try {
      const reply = await postPlaygroundChat(selectedModel, next)
      setMessages((previous) => [...previous, { role: 'assistant', content: reply }])
    } catch (err) {
      setError(err instanceof ApiError ? err.message || page.failed : page.failed)
    } finally {
      setSending(false)
    }
  }

  function clearConversation() {
    setMessages([])
    setError(null)
  }

  function startNewConversation() {
    setMessages([])
    setInput('')
    setError(null)
    setModel('')
  }

  return (
    <PageContainer className="py-12 sm:py-16">
      <PageHeader
        title={page.title}
        lead={page.lead}
        actions={
          <Button variant="secondary" onClick={startNewConversation} disabled={sending}>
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
                setError(null)
              }}
              disabled={sending}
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
              disabled={sending || messages.length === 0}
              onClick={clearConversation}
            >
              {page.clear}
            </Button>
          </div>

          <div className="mt-4 flex-1 space-y-3" aria-live="polite">
            {messages.length === 0 && !sending ? (
              <div className="glass-inset px-4 py-6">
                <p className="text-title font-semibold text-ink">{page.emptyTitle}</p>
                <p className="mt-2 max-w-xl text-meta leading-6 text-ink-3">
                  {page.emptyHint}
                </p>
              </div>
            ) : (
              messages.map((message, index) => (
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
              ))
            )}

            {sending ? (
              <div
                role="status"
                className="max-w-[92%] rounded-lg border border-line bg-surface px-3.5 py-3"
              >
                <div className="text-caption text-ink-3">{selectedModel}</div>
                <p className="mt-1 text-meta text-ink-3">{page.generating}</p>
              </div>
            ) : null}
          </div>

          {error ? (
            <p
              role="alert"
              className="mt-3 rounded-md bg-danger/10 px-3 py-2 text-meta leading-5 text-danger"
            >
              {error}
            </p>
          ) : null}

          <form
            className="mt-4 flex flex-col gap-2 border-t border-line pt-4 sm:flex-row sm:items-end"
            onSubmit={(event) => {
              event.preventDefault()
              void send()
            }}
          >
            <textarea
              aria-label={page.inputAria}
              rows={2}
              value={input}
              placeholder={page.inputPlaceholder}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  void send()
                }
              }}
              className="min-h-[52px] flex-1 resize-none rounded-md border border-line-strong bg-surface/85 px-3 py-2 text-body leading-6 text-ink placeholder:text-ink-3 focus:border-brand/60 focus:bg-surface focus:outline-none focus:ring-[3px] focus:ring-brand/20"
            />
            <Button
              type="submit"
              className="shrink-0"
              loading={sending}
              disabled={!input.trim() || sending || !selectedModel}
            >
              {sending ? page.sending : page.send}
            </Button>
          </form>
        </section>
      </div>
    </PageContainer>
  )
}
