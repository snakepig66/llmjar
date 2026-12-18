import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'

import { copy } from '@/copy'
import {
  changeAccountPassword,
  changePasswordByEmail,
  fetchSelfProfile,
  requestPasswordChangeProof,
  sendPasswordChangeEmailCode,
  type SelfProfile,
} from '@/features/auth/account'
import { ErrorBlock, Section, Skeleton } from '@/features/console/components/DataState'
import { Notice } from '@/features/console/components/form'
import { OAuthBindings } from '@/features/console/components/OAuthBindings'
import { TwoFactorCard } from '@/features/auth/TwoFactorCard'
import { ApiError, api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { useSession } from '@/lib/session'
import { Button, Input, PageHeader, PasswordInput, useToast } from '@/ui'

export const Route = createFileRoute('/console/account')({
  component: AccountPage,
})

const page = copy.pages.consoleAccount
const passwordCopy = page.password

const schema = z
  .object({
    current: z.string().min(1, passwordCopy.required),
    next: z.string().min(8, passwordCopy.tooShort),
    confirm: z.string().min(1, copy.validation.required),
  })
  .refine((values) => values.next === values.confirm, {
    path: ['confirm'],
    message: passwordCopy.mismatch,
  })
  .refine((values) => values.next !== values.current, {
    path: ['next'],
    message: passwordCopy.sameAsCurrent,
  })

type PasswordForm = z.infer<typeof schema>

const emailSchema = z
  .object({
    code: z.string().trim().min(1, passwordCopy.emailCodeRequired),
    next: z.string().min(8, passwordCopy.tooShort),
    confirm: z.string().min(1, copy.validation.required),
  })
  .refine((values) => values.next === values.confirm, {
    path: ['confirm'],
    message: passwordCopy.mismatch,
  })

type EmailPasswordFormValues = z.infer<typeof emailSchema>

function AccountPage() {
  const profile = useQuery({
    queryKey: ['account', 'self'],
    queryFn: fetchSelfProfile,
    staleTime: 60_000,
  })
  const [mode, setMode] = useState<'password' | 'email'>('password')

  return (
    <>
      <PageHeader title={page.title} lead={page.lead} />

      <Section className="mt-7" title={page.identity.title}>
        {profile.isPending ? (
          <div className="space-y-2">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-5 w-64" />
          </div>
        ) : profile.isError ? (
          <ErrorBlock error={profile.error} onRetry={() => void profile.refetch()} />
        ) : (
          <IdentityRows profile={profile.data} />
        )}
      </Section>

      <OAuthBindings />

      <section className="mt-6 glass p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-title font-semibold tracking-tight text-ink">
              {passwordCopy.title}
            </h2>
            <p className="mt-1.5 text-meta leading-6 text-ink-3">
              {mode === 'password' ? passwordCopy.hint : passwordCopy.emailModeHint}
            </p>
          </div>
          <div className="inline-flex rounded-lg border border-line bg-surface/60 p-1 text-meta">
            <button
              type="button"
              onClick={() => setMode('password')}
              className={cn(
                'rounded-md px-3 py-1.5 font-medium transition-colors',
                mode === 'password'
                  ? 'bg-panel text-ink shadow-sm'
                  : 'text-ink-3 hover:text-ink',
              )}
            >
              {passwordCopy.modePassword}
            </button>
            <button
              type="button"
              onClick={() => setMode('email')}
              className={cn(
                'rounded-md px-3 py-1.5 font-medium transition-colors',
                mode === 'email'
                  ? 'bg-panel text-ink shadow-sm'
                  : 'text-ink-3 hover:text-ink',
              )}
            >
              {passwordCopy.modeEmail}
            </button>
          </div>
        </div>

        {profile.isPending ? (
          <div className="mt-5 space-y-3">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : profile.isError ? null : mode === 'password' ? (
          profile.data.has_password === false ? (
            <Notice className="mt-4" title={passwordCopy.noPassword}>
              {passwordCopy.noPasswordHint}
            </Notice>
          ) : (
            <PasswordForm />
          )
        ) : (
          <EmailPasswordForm email={profile.data.email} />
        )}
      </section>

      <TwoFactorCard />

      <NotifyChannelCard />
    </>
  )
}

// NotifyChannelCard is the external-notification binding (WS-D2): one webhook
// or Telegram target per user, event-kind filtering and a live test button.
// The target is write-only — the API only echoes a masked hint.
function NotifyChannelCard() {
  const notify = page.notify
  const toast = useToast()
  const [kind, setKind] = useState<'webhook' | 'telegram'>('webhook')
  const [target, setTarget] = useState('')
  const [events, setEvents] = useState<string[]>([])
  const [enabled, setEnabled] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [configuredHint, setConfiguredHint] = useState('')

  const state = useQuery({
    queryKey: ['account', 'notify-channel'],
    queryFn: () =>
      api.get<{
        configured: boolean
        channel?: { kind: 'webhook' | 'telegram'; target: string; events: string[]; enabled: boolean }
      }>('/marketplace/notify-channel'),
    staleTime: 60_000,
  })
  useEffect(() => {
    const data = state.data
    if (!data?.configured || !data.channel) return
    setKind(data.channel.kind)
    setEvents(data.channel.events ?? [])
    setEnabled(data.channel.enabled)
    setConfiguredHint(data.channel.target)
  }, [state.data])

  const eventKinds = [
    ['listing_degraded', notify.eventListingDegraded],
    ['balance_low', notify.eventBalanceLow],
    ['review', notify.eventReview],
    ['withdrawal', notify.eventWithdrawal],
  ] as const

  return (
    <section className="mt-6 glass p-6">
      <h2 className="text-title font-semibold tracking-tight text-ink">{notify.title}</h2>
      <p className="mt-1.5 text-meta leading-6 text-ink-3">{notify.lead}</p>
      <p className="mt-1 text-caption text-ink-3">
        {configuredHint ? `${notify.configuredAs}: ${configuredHint}` : notify.notConfigured}
      </p>

      <div className="mt-5 space-y-4">
        <label className="block">
          <span className="text-meta text-ink-2">{notify.kind}</span>
          <select
            className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-meta text-ink"
            value={kind}
            onChange={(event) => setKind(event.target.value as 'webhook' | 'telegram')}
          >
            <option value="webhook">{notify.kindWebhook}</option>
            <option value="telegram">{notify.kindTelegram}</option>
          </select>
        </label>

        <label className="block">
          <span className="text-meta text-ink-2">{notify.target}</span>
          <Input
            className="mt-1"
            value={target}
            placeholder={notify.targetPlaceholder}
            onChange={(event) => setTarget(event.target.value)}
          />
        </label>

        <div>
          <span className="text-meta text-ink-2">{notify.events}</span>
          <p className="mt-0.5 text-caption text-ink-3">{notify.allEvents}</p>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
            {eventKinds.map(([value, label]) => (
              <label key={value} className="flex items-center gap-1.5 text-meta text-ink-2">
                <input
                  type="checkbox"
                  checked={events.includes(value)}
                  onChange={(event) =>
                    setEvents((prev) =>
                      event.target.checked ? [...prev, value] : prev.filter((item) => item !== value),
                    )
                  }
                />
                {label}
              </label>
            ))}
          </div>
        </div>

        <label className="flex items-center gap-2 text-meta text-ink-2">
          <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
          {notify.enabled}
        </label>

        <div className="flex items-center gap-3">
          <Button
            disabled={saving || target.trim() === ''}
            onClick={() => {
              setSaving(true)
              api
                .put('/marketplace/notify-channel', { kind, target: target.trim(), events, enabled })
                .then(() => {
                  toast.show({ title: notify.saved, tone: 'success' })
                  setConfiguredHint('')
                  void state.refetch()
                })
                .catch((err) => toast.show({ title: err instanceof ApiError ? err.message : notify.saveFailed, tone: 'error' }))
                .finally(() => setSaving(false))
            }}
          >
            {saving ? notify.saving : notify.save}
          </Button>
          <Button
            variant="secondary"
            disabled={testing || !state.data?.configured}
            onClick={() => {
              setTesting(true)
              api
                .post('/marketplace/notify-channel/test', {})
                .then(() => toast.show({ title: notify.testOk, tone: 'success' }))
                .catch((err) => toast.show({ title: err instanceof ApiError ? err.message : notify.testFailed, tone: 'error' }))
                .finally(() => setTesting(false))
            }}
          >
            {testing ? notify.testing : notify.test}
          </Button>
        </div>
      </div>
    </section>
  )
}

function IdentityRows({ profile }: { profile: SelfProfile }) {
  const session = useSession()
  const username = profile.username || session?.user?.username || '—'
  const displayName = profile.display_name || session?.user?.display_name || '—'
  const email = profile.email || '—'

  return (
    <dl className="grid gap-4 text-body sm:grid-cols-3">
      <div>
        <dt className="text-meta text-ink-3">{page.identity.username}</dt>
        <dd className="mt-0.5 break-all text-ink">{username}</dd>
      </div>
      <div>
        <dt className="text-meta text-ink-3">{page.identity.displayName}</dt>
        <dd className="mt-0.5 break-all text-ink">{displayName}</dd>
      </div>
      <div>
        <dt className="text-meta text-ink-3">{page.identity.boundEmail}</dt>
        <dd className="mt-0.5 break-all text-ink">{email}</dd>
      </div>
      <p className="text-meta leading-6 text-ink-3 sm:col-span-3">
        {page.identity.note}
      </p>
    </dl>
  )
}

function PasswordForm() {
  const toast = useToast()
  const {
    register,
    handleSubmit,
    reset,
    setError,
    clearErrors,
    formState: { errors, isSubmitting },
  } = useForm<PasswordForm>({
    resolver: zodResolver(schema),
    defaultValues: { current: '', next: '', confirm: '' },
  })

  const onSubmit = handleSubmit(async (values) => {
    clearErrors('root')
    try {
      const proof = await requestPasswordChangeProof(values.current)
      await changeAccountPassword(values.current, values.next, proof)
      reset()
      toast.show({ title: passwordCopy.success, tone: 'success' })
    } catch (error) {
      setError('root', {
        message: error instanceof ApiError ? error.message : passwordCopy.failed,
      })
    }
  })

  return (
    <form className="mt-5 space-y-4" onSubmit={onSubmit} noValidate>
      <div>
        <label
          htmlFor="account-current-password"
          className="mb-2 block text-body font-medium text-ink"
        >
          {passwordCopy.current}
        </label>
        <PasswordInput
          id="account-current-password"
          autoComplete="current-password"
          placeholder={passwordCopy.currentPlaceholder}
          invalid={Boolean(errors.current)}
          {...register('current')}
        />
        {errors.current ? (
          <p className="mt-1.5 text-meta text-danger">{errors.current.message}</p>
        ) : null}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label
            htmlFor="account-next-password"
            className="mb-2 block text-body font-medium text-ink"
          >
            {passwordCopy.next}
          </label>
          <PasswordInput
            id="account-next-password"
            autoComplete="new-password"
            placeholder={passwordCopy.nextPlaceholder}
            invalid={Boolean(errors.next)}
            {...register('next')}
          />
          {errors.next ? (
            <p className="mt-1.5 text-meta text-danger">{errors.next.message}</p>
          ) : (
            <p className="mt-1.5 text-meta text-ink-3">{passwordCopy.policyHint}</p>
          )}
        </div>
        <div>
          <label
            htmlFor="account-confirm-password"
            className="mb-2 block text-body font-medium text-ink"
          >
            {passwordCopy.confirm}
          </label>
          <PasswordInput
            id="account-confirm-password"
            autoComplete="new-password"
            placeholder={passwordCopy.confirmPlaceholder}
            invalid={Boolean(errors.confirm)}
            {...register('confirm')}
          />
          {errors.confirm ? (
            <p className="mt-1.5 text-meta text-danger">{errors.confirm.message}</p>
          ) : null}
        </div>
      </div>

      {errors.root?.message ? (
        <p
          role="alert"
          className="rounded-md border border-danger/25 bg-danger/10 px-3 py-2 text-meta leading-5 text-danger"
        >
          {errors.root.message}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button type="submit" loading={isSubmitting}>
          {isSubmitting ? passwordCopy.submitting : passwordCopy.submit}
        </Button>
      </div>
    </form>
  )
}

function EmailPasswordForm({ email }: { email?: string }) {
  const toast = useToast()
  const [cooldown, setCooldown] = useState(0)
  const [sending, setSending] = useState(false)

  const {
    register,
    handleSubmit,
    reset,
    setError,
    clearErrors,
    formState: { errors, isSubmitting },
  } = useForm<EmailPasswordFormValues>({
    resolver: zodResolver(emailSchema),
    defaultValues: { code: '', next: '', confirm: '' },
  })

  useEffect(() => {
    if (cooldown <= 0) return
    const timer = setInterval(() => {
      setCooldown((c) => (c <= 1 ? 0 : c - 1))
    }, 1000)
    return () => clearInterval(timer)
  }, [cooldown])

  if (!email) {
    return (
      <Notice className="mt-5" title={passwordCopy.noEmailTitle}>
        {passwordCopy.noEmailHint}
      </Notice>
    )
  }

  const handleSendCode = async () => {
    if (cooldown > 0 || sending) return
    setSending(true)
    clearErrors('root')
    try {
      await sendPasswordChangeEmailCode()
      setCooldown(60)
      toast.show({ title: passwordCopy.codeSent, tone: 'success' })
    } catch (error) {
      toast.show({
        title: error instanceof ApiError ? error.message : passwordCopy.sendCodeFailed,
        tone: 'error',
      })
    } finally {
      setSending(false)
    }
  }

  const onSubmit = handleSubmit(async (values) => {
    clearErrors('root')
    try {
      await changePasswordByEmail(values.code, values.next)
      reset()
      toast.show({ title: passwordCopy.success, tone: 'success' })
    } catch (error) {
      setError('root', {
        message: error instanceof ApiError ? error.message : passwordCopy.failed,
      })
    }
  })

  return (
    <form className="mt-5 space-y-4" onSubmit={onSubmit} noValidate>
      <div className="rounded-md border border-line bg-surface/50 p-3 text-meta text-ink-2">
        {passwordCopy.boundEmail(email)}
      </div>

      <div>
        <label
          htmlFor="account-email-code"
          className="mb-2 block text-body font-medium text-ink"
        >
          {passwordCopy.emailCode}
        </label>
        <div className="flex gap-2">
          <Input
            id="account-email-code"
            autoComplete="one-time-code"
            placeholder={passwordCopy.emailCodePlaceholder}
            invalid={Boolean(errors.code)}
            className="flex-1"
            {...register('code')}
          />
          <Button
            type="button"
            variant="secondary"
            onClick={() => void handleSendCode()}
            disabled={cooldown > 0 || sending}
            loading={sending}
          >
            {cooldown > 0 ? passwordCopy.resendCode(cooldown) : passwordCopy.sendCode}
          </Button>
        </div>
        {errors.code ? (
          <p className="mt-1.5 text-meta text-danger">{errors.code.message}</p>
        ) : null}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label
            htmlFor="account-email-next-password"
            className="mb-2 block text-body font-medium text-ink"
          >
            {passwordCopy.next}
          </label>
          <PasswordInput
            id="account-email-next-password"
            autoComplete="new-password"
            placeholder={passwordCopy.nextPlaceholder}
            invalid={Boolean(errors.next)}
            {...register('next')}
          />
          {errors.next ? (
            <p className="mt-1.5 text-meta text-danger">{errors.next.message}</p>
          ) : (
            <p className="mt-1.5 text-meta text-ink-3">{passwordCopy.policyHint}</p>
          )}
        </div>
        <div>
          <label
            htmlFor="account-email-confirm-password"
            className="mb-2 block text-body font-medium text-ink"
          >
            {passwordCopy.confirm}
          </label>
          <PasswordInput
            id="account-email-confirm-password"
            autoComplete="new-password"
            placeholder={passwordCopy.confirmPlaceholder}
            invalid={Boolean(errors.confirm)}
            {...register('confirm')}
          />
          {errors.confirm ? (
            <p className="mt-1.5 text-meta text-danger">{errors.confirm.message}</p>
          ) : null}
        </div>
      </div>

      {errors.root?.message ? (
        <p
          role="alert"
          className="rounded-md border border-danger/25 bg-danger/10 px-3 py-2 text-meta leading-5 text-danger"
        >
          {errors.root.message}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button type="submit" loading={isSubmitting}>
          {isSubmitting ? passwordCopy.submitting : passwordCopy.submit}
        </Button>
      </div>
    </form>
  )
}
