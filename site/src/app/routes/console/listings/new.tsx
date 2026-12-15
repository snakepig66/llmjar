import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import { useForm, type UseFormRegister } from 'react-hook-form'
import { z } from 'zod'

import { copy } from '@/copy'
import { SellerOnly } from '@/features/seller/SellerOnly'
import { cn } from '@/lib/cn'
import {
  Button,
  Input,
  ModelName,
  PageHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
  useToast,
} from '@/ui'

import {
  createListing,
  probeListing,
  sellerChannelKind,
  sellerGroupsQuery,
  sellerListingsQuery,
  sellerVendorsQuery,
  startWBAuth,
  wbAuthStatus,
  type ProbeResult,
  type WBAuthStatus,
  type SellerQuotaWindow,
  type SellerVendor,
  type CreateListingInput,
} from '@/features/seller/api'
import type {
  PoolModelOption,
  SellerModelConfig,
  UpstreamModelOption,
} from '@/features/seller/api'
import { ChannelModelsEditor } from '@/features/seller/ChannelModelsEditor'
import { Field, notify, Skeleton } from '@/features/seller/components'
import {
  duplicateKeyIssue,
  sellerErrorMessage,
  type DuplicateKeyIssue,
} from '@/features/seller/errors'
import { parseYuanToMicro } from '@/features/seller/money-input'
import { MultiplierSlider } from '@/features/seller/MultiplierSlider'
import {
  buildVerificationMatrix,
  canSubmit,
  CUSTOM_VENDOR_ID,
  DEFAULT_MULTIPLIER_MILLI,
  maskApiKey,
  parseApiKeys,
  validApiKeys,
  validCustomURL,
  validModelMultiplier,
  validRequestHeaders,
  type VerificationCell,
  type WizardSnapshot,
} from '@/features/seller/wizard'

export const Route = createFileRoute('/console/listings/new')({
  // The list page is open to buyers so they can sign up; creating a channel
  // still needs an active seller.
  component: () => (
    <SellerOnly>
      <NewListingPage />
    </SellerOnly>
  ),
})

const page = copy.pages.sellerListingNew
const validation = page.validation
const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/
const PROBE_DEBOUNCE_MS = 500
const DAY_KEYS = ['weekday', 'weekend', 'holiday'] as const
type DayKey = (typeof DAY_KEYS)[number]

const windowGroupSchema = z.object({
  enabled: z.boolean(),
  firstStart: z.string(),
  firstEnd: z.string(),
  secondStart: z.string(),
  secondEnd: z.string(),
})

const wizardSchema = z
  .object({
    url: z
      .string()
      .trim()
      .min(1, validation.url)
      .refine((value) => validCustomURL(value), validation.url),
    api_keys: z
      .string()
      .refine(
        (value) => value.trim() === '' || validApiKeys(parseApiKeys(value)),
        validation.key,
      ),
    models: z.array(z.string()).min(1, validation.models),
    concurrency: z
      .number()
      .int(validation.concurrency)
      .min(1, validation.concurrency)
      .max(1000, validation.concurrency),
    rpm: z.number().int(validation.rpm).min(0, validation.rpm).max(1_000_000, validation.rpm),
    daily_cap_yuan: z.string().refine((value) => {
      const micro = parseYuanToMicro(value)
      return micro !== null && micro <= 1_000_000_000_000n
    }, validation.dailyCap),
    availability: z.object({
      weekday: windowGroupSchema,
      weekend: windowGroupSchema,
      holiday: windowGroupSchema,
    }),
    key_strategy: z.enum(['weighted', 'primary_backup']),
    affinity: z.boolean(),
    headers: z.string(),
    extra_endpoints: z.array(z.string()),
    plan_terms_accepted: z.boolean(),
    auto_checkin: z.boolean(),
  })
  .superRefine((value, ctx) => {
    for (const day of DAY_KEYS) {
      const group = value.availability[day]
      if (!group.enabled) continue
      for (const [startKey, endKey] of [
        ['firstStart', 'firstEnd'],
        ['secondStart', 'secondEnd'],
      ] as const) {
        const start = group[startKey]
        const end = group[endKey]
        if (!timeRe.test(start) || !timeRe.test(end) || end <= start) {
          ctx.addIssue({
            code: 'custom',
            path: ['availability', day, endKey],
            message: validation.hours,
          })
        }
      }
    }
    if (value.headers.trim() && !validRequestHeaders(value.headers)) {
      ctx.addIssue({ code: 'custom', path: ['headers'], message: validation.headers })
    }
  })

type WizardForm = z.infer<typeof wizardSchema>

const emptyWindowGroup = {
  enabled: false,
  firstStart: '09:00',
  firstEnd: '12:00',
  secondStart: '12:00',
  secondEnd: '18:00',
}

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六']

/** Human-readable plan quota window from the channel's quota_window JSON. */
function planWindowText(window: SellerQuotaWindow | undefined): string | null {
  if (!window) return null
  if (window.mode === 'weekly' && typeof window.weekday === 'number') {
    const weekday = WEEKDAYS[window.weekday] ?? String(window.weekday)
    const hour = String(window.hour ?? 0).padStart(2, '0')
    const minute = String(window.minute ?? 0).padStart(2, '0')
    return page.plan.windowWeekly(weekday, `${hour}:${minute}`)
  }
  const seconds = window.period_seconds
  if (typeof seconds !== 'number' || seconds <= 0) return null
  if (window.mode === 'rolling') {
    return page.plan.windowRolling(String(Math.max(1, Math.round(seconds / 60))))
  }
  const hours = seconds / 3600
  const hoursText = Number.isInteger(hours) ? String(hours) : hours.toFixed(1)
  return page.plan.windowFixed(hoursText, window.reset_timezone ?? 'UTC')
}

function hostOf(raw: string): string | null {
  if (!raw) return null
  try {
    return new URL(raw).hostname.toLowerCase()
  } catch {
    return null
  }
}

/** The registered channel whose protocol host matches the typed address. */
function vendorForURL(raw: string, vendors: readonly SellerVendor[]): SellerVendor | undefined {
  const host = hostOf(raw.trim())
  if (!host) return undefined
  return vendors.find((vendor) => {
    return (
      hostOf(vendor.protocols.openai) === host || hostOf(vendor.protocols.anthropic) === host
    )
  })
}

function defaultEndpointsFor(vendor: SellerVendor | undefined): string[] {
  if (!vendor) return ['openai_chat']
  const out: string[] = []
  if (vendor.protocols.openai) out.push('openai_chat')
  if (vendor.protocols.anthropic) out.push('anthropic_messages')
  return out.length > 0 ? out : ['openai_chat']
}

interface FlatHours {
  windows: { start: string; end: string }[]
  valid: boolean
  any: boolean
}

/** Flatten the day-type groups into the backend's [{start,end}] hours contract. */
function flattenHours(availability: WizardForm['availability']): FlatHours {
  const windows: { start: string; end: string }[] = []
  let valid = true
  let any = false
  for (const day of DAY_KEYS) {
    const group = availability[day]
    if (!group.enabled) continue
    any = true
    for (const [start, end] of [
      [group.firstStart, group.firstEnd],
      [group.secondStart, group.secondEnd],
    ]) {
      if (!timeRe.test(start) || !timeRe.test(end) || end <= start) {
        valid = false
        continue
      }
      if (!windows.some((w) => w.start === start && w.end === end)) {
        windows.push({ start, end })
      }
    }
  }
  return { windows, valid, any }
}

function endpointLabel(endpoint: string): string {
  return page.advanced.endpointNames[endpoint] ?? endpoint
}

/** Radio-dot indicator on the listing-mode cards. */
function ModeCheck({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'ml-auto grid h-5 w-5 shrink-0 place-items-center rounded-full border text-[11px] leading-none',
        checked
          ? 'border-brand bg-brand text-white'
          : 'border-line bg-surface/80 text-transparent',
      )}
    >
      ✓
    </span>
  )
}

function TrustBadge({
  trust,
  recognizing,
  error,
}: {
  trust: ProbeResult['trust_pool']
  recognizing: boolean
  error: string | null
}) {
  if (recognizing) {
    return (
      <Tag dot aria-live="polite">
        {page.trust.probing}
      </Tag>
    )
  }
  if (error) {
    return <span className="text-meta leading-5 text-danger">{error}</span>
  }
  if (!trust) {
    return <span className="text-meta text-ink-3">{page.trust.idle}</span>
  }
  const tone = trust.trust === 'blocked' ? 'danger' : trust.trust === 'trusted' ? 'brand' : 'neutral'
  return (
    <div className="flex flex-wrap items-center gap-2" aria-live="polite">
      <Tag tone={tone} dot>
        {trust.badge_text || page.trust.unlisted}
      </Tag>
      {trust.endpoints.length > 0
        ? trust.endpoints.map((endpoint) => (
            <Tag key={endpoint} tone="neutral">
              {endpointLabel(endpoint)}
            </Tag>
          ))
        : null}
    </div>
  )
}

function AvailabilityGroup({
  day,
  label,
  register,
  error,
}: {
  day: DayKey
  label: string
  register: UseFormRegister<WizardForm>
  error?: string
}) {
  return (
    <div className="glass-inset p-4">
      <label className="flex items-center gap-2 text-meta font-medium text-ink">
        <input
          type="checkbox"
          className="h-4 w-4 accent-brand"
          {...register(`availability.${day}.enabled`)}
        />
        {page.limits.enable(label)}
      </label>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {(
          [
            ['first', 'firstStart', 'firstEnd'],
            ['second', 'secondStart', 'secondEnd'],
          ] as const
        ).map(([slot, startKey, endKey]) => {
          const slotLabel = slot === 'first' ? page.limits.first : page.limits.second
          return (
            <div key={slot}>
              <span className="block text-meta text-ink-3">{slotLabel}</span>
              <div className="mt-1 flex items-center gap-2">
                <Input
                  type="time"
                  aria-label={`${label}${slotLabel}${page.limits.start}`}
                  {...register(`availability.${day}.${startKey}` as const)}
                />
                <span className="text-ink-3" aria-hidden="true">
                  –
                </span>
                <Input
                  type="time"
                  aria-label={`${label}${slotLabel}${page.limits.end}`}
                  {...register(`availability.${day}.${endKey}` as const)}
                />
              </div>
            </div>
          )
        })}
      </div>
      {error ? (
        <p className="mt-2 text-meta text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}

function simplifyProbeError(reason?: string): string {
  if (!reason) return '检测未通过'
  const lower = reason.toLowerCase()
  if (
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('unauthorized') ||
    lower.includes('forbidden') ||
    lower.includes('key 无效') ||
    lower.includes('无权')
  ) {
    return 'Key 无效或没权限'
  }
  if (
    lower.includes('402') ||
    lower.includes('balance') ||
    lower.includes('quota') ||
    lower.includes('insufficient') ||
    lower.includes('余额') ||
    lower.includes('欠费')
  ) {
    return '上游余额不足'
  }
  if (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('deadline') ||
    lower.includes('超时') ||
    lower.includes('connect') ||
    lower.includes('connection') ||
    lower.includes('dns') ||
    lower.includes('no such host') ||
    lower.includes('refused') ||
    lower.includes('unreachable') ||
    lower.includes('连不上')
  ) {
    return '地址连不上'
  }
  return reason
}

export function NewListingPage() {
  const toast = useToast()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [multipliers, setMultipliers] = useState<Record<string, number>>({})
  const [upstreamAliases, setUpstreamAliases] = useState<Record<string, string>>({})
  // P4: per-key weight (weighted_round_robin) keyed by the raw key text.
  const [weights, setWeights] = useState<Record<string, number>>({})
  const [batchMultiplier, setBatchMultiplier] = useState('0.8')
  const [batchApplied, setBatchApplied] = useState(false)
  const [recognition, setRecognition] = useState<ProbeResult | null>(null)
  const [recognizing, setRecognizing] = useState(false)
  const [recognizeError, setRecognizeError] = useState<string | null>(null)
  const [keyProbes, setKeyProbes] = useState<Record<string, ProbeResult>>({})
  const [probeErrors, setProbeErrors] = useState<Record<string, string>>({})
  const [probingKeys, setProbingKeys] = useState(false)
  const [manualEndpoints, setManualEndpoints] = useState<string[]>([])
  const [duplicate, setDuplicate] = useState<DuplicateKeyIssue | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [wbSession, setWBSession] = useState<{
    id: string
    account: string
    models: string[]
    catalog: Pick<
      WBAuthStatus,
      'upstream_models' | 'pool_models' | 'verified_models' | 'coefficients'
    > | null
  } | null>(null)
  const [wbAuthID, setWBAuthID] = useState<string | null>(null)
  const [wbStarting, setWBStarting] = useState(false)
  const [wbError, setWBError] = useState<string | null>(null)

  const form = useForm<WizardForm>({
    resolver: zodResolver(wizardSchema),
    mode: 'onTouched',
    defaultValues: {
      url: '',
      api_keys: '',
      models: [],
      concurrency: 5,
      rpm: 0,
      daily_cap_yuan: '0',
      availability: {
        weekday: { ...emptyWindowGroup },
        weekend: { ...emptyWindowGroup },
        holiday: { ...emptyWindowGroup },
      },
      key_strategy: 'weighted',
      affinity: true,
      headers: '',
      extra_endpoints: [],
      plan_terms_accepted: false,
      auto_checkin: false,
    },
  })
  const values = form.watch()
  const keys = parseApiKeys(values.api_keys)
  const firstKey = keys[0] ?? ''

  const vendors = useQuery(sellerVendorsQuery())
  const groups = useQuery(sellerGroupsQuery())  // P4: an existing group for the matched vendor means the new keys join that
  // logical channel instead of creating another one.
  const allVendors = useMemo(() => vendors.data ?? [], [vendors.data])
  const matchedVendor = vendorForURL(values.url, allVendors)
  const existingGroup = useMemo(
    () =>
      matchedVendor
        ? (groups.data ?? []).find((group) => group.vendor_slug === matchedVendor.id)
        : undefined,
    [groups.data, matchedVendor],
  )
  const isCustomAddress = Boolean(validCustomURL(values.url) && !matchedVendor)
  const isWB = matchedVendor?.id === 'workbuddy'
  const requiresPlanTerms = Boolean(
    matchedVendor && sellerChannelKind(matchedVendor) === 'plan',
  )
  const quotaWindowText = requiresPlanTerms
    ? planWindowText(matchedVendor?.quota_window)
    : null

  // WorkBuddy sign-in poll: while a session is pending, ask the backend every
  // 2s; each call is one upstream token poll. Authorization finishes in place
  // of a callback — WorkBuddy never redirects back.
  useEffect(() => {
    if (!wbAuthID || wbSession) return
    const timer = setInterval(() => {
      wbAuthStatus(wbAuthID)
        .then((s) => {
          if (s.status === 'authorized') {
            setWBSession({
              id: wbAuthID,
              account: s.account_name ?? '',
              models: (s.models ?? []).map((m) => m.id),
              catalog:
                s.upstream_models || s.pool_models
                  ? {
                      upstream_models: s.upstream_models,
                      pool_models: s.pool_models,
                      verified_models: s.verified_models,
                      coefficients: s.coefficients,
                    }
                  : null,
            })
            setWBAuthID(null)
          } else if (s.status === 'failed') {
            setWBError(s.error || page.wb.failed)
            setWBAuthID(null)
          }
        })
        .catch((error: unknown) => {
          setWBError(sellerErrorMessage(error))
          setWBAuthID(null)
        })
    }, 2000)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wbAuthID, wbSession])

  async function connectWB() {
    setWBError(null)
    setWBSession(null)
    setWBStarting(true)
    try {
      const start = await startWBAuth()
      window.open(start.auth_url, '_blank', 'noopener')
      setWBAuthID(start.session_id)
    } catch (error) {
      setWBError(sellerErrorMessage(error))
    } finally {
      setWBStarting(false)
    }
  }

  const probeInput = (key: string, modelsToProbe?: string[]) => ({
    vendor_id: matchedVendor?.id ?? '',
    api_key: key,
    models: modelsToProbe ?? values.models ?? [],
    custom_base_url: matchedVendor ? undefined : values.url.trim(),
  })

  // Live recognition: debounce 500ms after the address and the first key are
  // both usable, then classify the address through the probe endpoint.
  const recognitionSignature = `${values.url.trim()}|${matchedVendor?.id ?? ''}|${firstKey}`
  useEffect(() => {
    setRecognizeError(null)
    if (!validCustomURL(values.url) || !validApiKeys([firstKey])) {
      setRecognition(null)
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      setRecognizing(true)
      probeListing(probeInput(firstKey))
        .then((result) => {
          if (cancelled) return
          setRecognition(result)
          setKeyProbes((current) => ({ ...current, [firstKey]: result }))
        })
        .catch((error: unknown) => {
          if (!cancelled) setRecognizeError(sellerErrorMessage(error))
        })
        .finally(() => {
          if (!cancelled) setRecognizing(false)
        })
    }, PROBE_DEBOUNCE_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
    // probeInput is derived from these values; listing them individually keeps
    // the effect from restarting on unrelated form updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recognitionSignature])

  const trust = recognition?.trust_pool ?? null
  const trustEndpoints = trust?.endpoints ?? []
  const trustEndpointSignature = trustEndpoints.join('|')

  useEffect(() => {
    setManualEndpoints(trustEndpoints)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trustEndpointSignature])

  const endpoints =
    manualEndpoints.length > 0
      ? manualEndpoints
      : trustEndpoints.length > 0
        ? trustEndpoints
        : defaultEndpointsFor(matchedVendor)

  const probed = Boolean(recognition) || Object.keys(keyProbes).length > 0
  // ShareLLM-style catalogue: every upstream name with its suggested pool
  // match, plus the full priced pool the seller may pick from directly.
  // For an authorized WorkBuddy account the catalogue comes from the
  // wb-auth/status response: the account's own model ids as upstream names
  // (each with a suggested pool alias), and the full priced sellable pool —
  // the same shape a key probe returns.
  const wbCatalog = wbSession?.catalog ?? null
  const upstreamOptions = useMemo(() => {
    if (isWB) {
      return wbCatalog?.upstream_models ?? []
    }
    const seen = new Map<string, UpstreamModelOption>()
    const sources = [recognition, ...Object.values(keyProbes)]
    for (const probe of sources) {
      for (const row of probe?.upstream_models ?? []) {
        if (!seen.has(row.upstream)) seen.set(row.upstream, row)
      }
    }
    return Array.from(seen.values())
  }, [isWB, wbCatalog, recognition, keyProbes])
  const poolOptions = useMemo(() => {
    if (isWB) {
      return wbCatalog?.pool_models ?? []
    }
    const sources = [recognition, ...Object.values(keyProbes)]
    for (const probe of sources) {
      if (probe?.pool_models && probe.pool_models.length > 0) return probe.pool_models
    }
    return [] as PoolModelOption[]
  }, [isWB, wbCatalog, matchedVendor, recognition, keyProbes])
  const poolIds = useMemo(() => new Set(poolOptions.map((p) => p.model)), [poolOptions])
  const suggestedAlias = useMemo(() => {
    const out: Record<string, string> = {}
    for (const row of upstreamOptions) {
      if (row.suggested_model && !out[row.suggested_model]) out[row.suggested_model] = row.upstream
    }
    return out
  }, [upstreamOptions])
  const aliasFor = (model: string) => upstreamAliases[model] ?? suggestedAlias[model] ?? model
  const suggestedModels = useMemo(() => {
    const union = new Set<string>()
    Object.values(keyProbes).forEach((probe) => {
      for (const model of probe.verified_models ?? []) union.add(model)
    })
    if (recognition?.verified_models) {
      for (const model of recognition.verified_models) union.add(model)
    }
    if (wbCatalog?.verified_models) {
      for (const model of wbCatalog.verified_models) union.add(model)
    }
    return Array.from(union).sort()
  }, [keyProbes, recognition, wbCatalog])
  // Pool picks the upstream matcher did not suggest still count as available.
  const availableModels = useMemo(() => {
    const union = new Set(suggestedModels)
    for (const model of values.models ?? []) if (poolIds.has(model)) union.add(model)
    return Array.from(union).sort()
  }, [suggestedModels, values.models, poolIds])

  // Only preselect models that have been detected as available (verified_models).
  useEffect(() => {
    if (suggestedModels.length > 0) {
      const current = form.getValues('models') ?? []
      if (current.length === 0) {
        form.setValue('models', suggestedModels, { shouldValidate: true })
        setMultipliers((previous) => {
          const updated = { ...previous }
          for (const model of suggestedModels) {
            if (!validModelMultiplier(updated[model])) {
              updated[model] = DEFAULT_MULTIPLIER_MILLI
            }
          }
          return updated
        })
      }
    }
  }, [suggestedModels, form])

  // Automatically probe all keys when a valid URL and API keys are entered.
  useEffect(() => {
    if (!validCustomURL(values.url) || !validApiKeys(keys)) return
    const timer = setTimeout(() => {
      void probeAllKeys()
    }, PROBE_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [values.url, values.api_keys])

  const flatHours = flattenHours(values.availability)
  const headersValid = trust?.trust === 'unlisted' ? validRequestHeaders(values.headers) : true
  const hasPassedKey = isWB ? Boolean(wbSession) : keys.some((k) => keyProbes[k]?.key_valid)
  const snapshot: WizardSnapshot = {
    url: values.url,
    vendorId: matchedVendor?.id ?? (isCustomAddress ? CUSTOM_VENDOR_ID : ''),
    customBaseURL: matchedVendor ? undefined : values.url.trim(),
    apiKeys: isWB && wbSession ? ['wb-oauth'] : keys,
    hasPassedKey,
    trust,
    probe: recognition,
    availableModels,
    selectedModels: values.models,
    modelMultipliers: multipliers,
    concurrency: values.concurrency,
    rpm: values.rpm,
    dailyCapYuan: values.daily_cap_yuan,
    hoursValid: flatHours.valid,
    headersValid,
    requiresPlanTerms,
    planTermsAccepted: values.plan_terms_accepted,
  }

  const create = useMutation({
    mutationFn: async (payloads: CreateListingInput[]) => {
      for (const payload of payloads) {
        await createListing(payload)
      }
      return payloads.length
    },
    onSuccess: (count) => {
      setDuplicate(null)
      setSubmitError(null)
      notify(toast, {
        title: count > 1 ? page.successCount(count) : page.success,
        tone: 'success',
      })
      void queryClient.invalidateQueries({ queryKey: sellerListingsQuery().queryKey })
      void navigate({ to: '/console/listings' })
    },
    onError: (error) => {
      const issue = duplicateKeyIssue(error)
      if (issue) setDuplicate(issue)
      else setSubmitError(sellerErrorMessage(error))
    },
  })

  async function probeOneKey(key: string, force: boolean, modelsToProbe?: string[]): Promise<void> {
    if (!force && keyProbes[key]) return
    try {
      const result = await probeListing(probeInput(key, modelsToProbe))
      setKeyProbes((current) => ({ ...current, [key]: result }))
      setProbeErrors((current) => {
        const next = { ...current }
        delete next[key]
        return next
      })
    } catch (error) {
      setProbeErrors((current) => ({ ...current, [key]: sellerErrorMessage(error) }))
    }
  }

  async function probeAllKeys(force = false, modelsToProbe?: string[]): Promise<void> {
    if (probingKeys || !validApiKeys(keys) || !validCustomURL(values.url)) return
    setProbingKeys(true)
    try {
      for (const key of keys) {
        await probeOneKey(key, force, modelsToProbe)
      }
    } finally {
      setProbingKeys(false)
    }
  }

  function applyBatchMultiplier() {
    const parsed = Number(batchMultiplier)
    if (!Number.isFinite(parsed)) return
    const milli = Math.min(1000, Math.max(100, Math.round(parsed * 1000)))
    setMultipliers((current) => {
      const next = { ...current }
      for (const model of availableModels) next[model] = milli
      return next
    })
    setBatchApplied(true)
  }

  function payloadsFor(mode: 'passing' | 'draft'): CreateListingInput[] {
    const data = form.getValues()
    const dailyCap = parseYuanToMicro(data.daily_cap_yuan)
    if (dailyCap === null) return []
    const representative = data.models[0]
    const multiplierMilli = multipliers[representative] ?? DEFAULT_MULTIPLIER_MILLI
    if (!validModelMultiplier(multiplierMilli)) return []
    const hours = flatHours.windows.length > 0 ? JSON.stringify(flatHours.windows) : ''
    const keyStrategy: 'weighted_round_robin' | 'primary_backup' =
      data.key_strategy === 'primary_backup' ? 'primary_backup' : 'weighted_round_robin'
    const base = {
      vendor_id: matchedVendor?.id ?? '',
      multiplier_milli: multiplierMilli,
      concurrency: data.concurrency,
      rpm: data.rpm,
      daily_cap_micro: Number(dailyCap),
      hours,
      plan_terms_accepted: requiresPlanTerms ? data.plan_terms_accepted : false,
      custom_base_url: matchedVendor ? undefined : data.url.trim(),
      key_strategy: keyStrategy,
      affinity_enabled: data.affinity,
    }
    if (isWB) {
      if (!wbSession || data.models.length === 0) return []
      const model_configs = data.models.map((model) => ({
        model,
        upstream_model: aliasFor(model),
        multiplier_milli: multipliers[model] ?? DEFAULT_MULTIPLIER_MILLI,
      }))
      return [
        {
          ...base,
          wb_session: wbSession.id,
          auto_checkin: data.auto_checkin,
          models: data.models,
          weight: 100,
          model_configs,
        },
      ]
    }
    const payloads: CreateListingInput[] = []
    for (const key of keys) {
      const probe = keyProbes[key]
      const callable = new Set(probe ? (probe.verified_models ?? probe.models ?? []) : [])
      const models =
        mode === 'passing'
          ? data.models.filter(
              (model) => probe?.key_valid && (callable.has(model) || poolIds.has(model)),
            )
          : [...data.models]
      if (models.length === 0) continue
      const weight = Math.min(10000, Math.max(1, Math.round(weights[key] ?? 100)))
      const model_configs = models.map((model) => ({
        model,
        upstream_model: aliasFor(model),
        multiplier_milli: multipliers[model] ?? DEFAULT_MULTIPLIER_MILLI,
      }))
      payloads.push({ ...base, api_key: key, models, weight, model_configs })
    }
    return payloads
  }

  function publishPassing() {
    const payloads = payloadsFor('passing')
    if (payloads.length === 0) return
    setDuplicate(null)
    setSubmitError(null)
    create.mutate(payloads)
  }

  function keepAsDraft() {
    const payloads = payloadsFor('draft')
    if (payloads.length === 0) return
    setDuplicate(null)
    setSubmitError(null)
    create.mutate(payloads)
  }

  function pickWorkBuddy() {
    form.setValue('url', 'https://copilot.tencent.com', {
      shouldValidate: true,
      shouldDirty: true,
    })
    form.setValue('api_keys', '', { shouldValidate: true, shouldDirty: true })
    setWBSession(null)
    setWBAuthID(null)
    setWBError(null)
  }

  function switchToManual() {
    form.setValue('url', '', { shouldValidate: true, shouldDirty: true })
    setWBSession(null)
    setWBAuthID(null)
    setWBError(null)
  }

  const verification = buildVerificationMatrix(keys, values.models, endpoints, keyProbes)
  const passedCount = verification.filter((cell) => cell.ok).length
  const hasPassingModels = isWB
    ? Boolean(wbSession) && values.models.length > 0
    : keys.some((key) => {
        const probe = keyProbes[key]
        if (!probe?.key_valid) return false
        const callable = new Set(probe.verified_models ?? probe.models ?? [])
        return values.models.some((model) => callable.has(model) || poolIds.has(model))
      })
  // Single-page progress: the three required ingredients of a listing.
  const readiness = useMemo(() => {
    const items = [
      { label: page.progress.url, done: validCustomURL(values.url) },
      { label: page.progress.key, done: hasPassedKey },
      { label: page.progress.models, done: values.models.length > 0 },
    ]
    return items
  }, [values.url, hasPassedKey, values.models])

  return (
    <>
      <PageHeader
        title={page.title}
        lead={page.lead}
        actions={
          <div className="flex flex-wrap gap-2" title={page.requiredHint}>
            {readiness.map((item) => (
              <Tag key={item.label} tone={item.done ? 'brand' : 'neutral'} dot>
                {item.label}
              </Tag>
            ))}
          </div>
        }
      />

      <form
        className="mt-6 space-y-6"
        onSubmit={(event) => event.preventDefault()}
      >
        <section className="glass p-6">
          <header className="border-b border-line pb-4">
            <h2 className="text-title font-semibold tracking-tight text-ink">
              {page.steps[0]}
            </h2>
            <p className="mt-1 text-meta leading-5 text-ink-3">{page.stepLead[0]}</p>
          </header>
          <div className="space-y-6 pt-5">
              <div className="grid gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  aria-pressed={!isWB}
                  onClick={() => {
                    if (isWB) switchToManual()
                  }}
                  className={cn(
                    'flex items-center gap-3.5 rounded-xl border p-4 text-left transition-colors',
                    !isWB
                      ? 'border-brand bg-brand-soft'
                      : 'border-line bg-surface/85 hover:border-brand/50 hover:bg-surface',
                  )}
                >
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-line bg-surface text-ink-2">
                    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <circle cx="5.5" cy="10.5" r="3" stroke="currentColor" strokeWidth="1.4" />
                      <path
                        d="M7.8 8.2 12.5 3.5M10.5 5.5l1.8 1.8M12.5 3.5l.9.9"
                        stroke="currentColor"
                        strokeWidth="1.4"
                        strokeLinecap="round"
                      />
                    </svg>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-body font-medium text-ink">{page.mode.key}</span>
                    <span className="mt-0.5 block text-meta leading-5 text-ink-3">
                      {page.mode.keyHint}
                    </span>
                  </span>
                  <ModeCheck checked={!isWB} />
                </button>
                <button
                  type="button"
                  aria-pressed={isWB}
                  onClick={() => {
                    if (!isWB) pickWorkBuddy()
                  }}
                  className={cn(
                    'flex items-center gap-3.5 rounded-xl border p-4 text-left transition-colors',
                    isWB
                      ? 'border-brand bg-brand-soft'
                      : 'border-line bg-surface/85 hover:border-brand/50 hover:bg-surface',
                  )}
                >
                  <img
                    src="/vendors/workbuddy.svg"
                    alt=""
                    className="h-10 w-10 shrink-0 rounded-full"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-body font-medium text-ink">{page.mode.sub}</span>
                    <span className="mt-0.5 block text-meta leading-5 text-ink-3">
                      {page.mode.subHint}
                    </span>
                  </span>
                  <ModeCheck checked={isWB} />
                </button>
              </div>

              {isWB ? (
                  <div className="max-w-2xl rounded-xl border border-brand/30 bg-brand-soft px-5 py-4">
                    <div className="flex items-start gap-3.5">
                      <img
                        src="/vendors/workbuddy.svg"
                        alt=""
                        className="h-10 w-10 shrink-0 rounded-full"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-body font-medium text-ink">WorkBuddy</span>
                          <span className="font-mono text-caption text-ink-3">
                            copilot.tencent.com
                          </span>
                        </div>
                        <p className="mt-0.5 text-meta leading-5 text-ink-3">{page.wb.lead}</p>
                      </div>
                    </div>
                    <div className="mt-4 border-t border-brand/15 pt-4">
                    {wbSession ? (
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                        <span className="flex items-center gap-2 text-meta font-medium text-[var(--color-ok-ink)]">
                          <span aria-hidden="true">✓</span>
                          {page.wb.connected(wbSession.account || page.wb.accountFallback)}
                        </span>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => void connectWB()}
                        >
                          {page.wb.reconnect}
                        </Button>
                      </div>
                    ) : (
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          onClick={() => void connectWB()}
                          loading={wbStarting || Boolean(wbAuthID)}
                          disabled={wbStarting}
                        >
                          {wbAuthID ? page.wb.waiting : page.wb.connect}
                        </Button>
                        {wbAuthID ? (
                          <span className="text-meta text-ink-3">{page.wb.waitingHint}</span>
                        ) : null}
                      </div>
                    )}
                    {wbError ? (
                      <p className="mt-2 text-meta text-danger" role="alert">
                        {wbError}
                      </p>
                    ) : null}
                    <label className="mt-3 flex items-center gap-2 text-meta text-ink">
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-brand"
                        {...form.register('auto_checkin')}
                      />
                      {page.wb.autoCheckin}
                    </label>
                    <p className="mt-1 text-caption leading-5 text-ink-3">
                      {page.wb.autoCheckinHint}
                    </p>
                    </div>
                  </div>
                ) : null}

              {!isWB ? (
                <>
                  <section className="max-w-2xl space-y-4">
                <Field
                  label={page.url.label}
                  htmlFor="new-listing-url"
                  error={form.formState.errors.url?.message}
                >
                  <Input
                    id="new-listing-url"
                    type="url"
                    spellCheck={false}
                    placeholder={page.url.placeholder}
                    invalid={Boolean(form.formState.errors.url)}
                    {...form.register('url')}
                  />
                </Field>
                <Field
                  label={page.key.label}
                  htmlFor="new-listing-keys"
                  hint={page.key.hint}
                  error={form.formState.errors.api_keys?.message}
                >
                  <textarea
                    id="new-listing-keys"
                    rows={4}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={page.key.placeholder}
                    aria-invalid={Boolean(form.formState.errors.api_keys) || undefined}
                    className="w-full rounded-md border border-line-strong bg-surface/85 backdrop-blur-md px-4 py-3 font-mono text-body text-ink transition-colors placeholder:text-ink-3 focus:border-brand/60 focus:bg-surface focus:outline-none focus:ring-[3px] focus:ring-brand/20 aria-[invalid=true]:border-danger"
                    {...form.register('api_keys')}
                  />
                </Field>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-meta text-ink-3">
                    {keys.length > 0 ? page.key.count(keys.length) : page.key.empty}
                  </span>
                  <TrustBadge
                    trust={trust}
                    recognizing={recognizing}
                    error={recognizeError}
                  />
                </div>
                {keys.length > 0 ? (
                  <div className="mt-3 space-y-2">
                    <div className="divide-y divide-line rounded-md border border-line bg-surface/70">
                      {keys.map((k) => {
                        const probe = keyProbes[k]
                        const isOk = probe?.key_valid
                        const isProbing = probingKeys && !probe
                        return (
                          <div key={k} className="flex items-center justify-between px-3 py-2 text-meta">
                            <span className="font-mono text-ink">{maskApiKey(k)}</span>
                            <div className="flex items-center gap-2">
                              {isProbing ? (
                                <span className="text-caption text-ink-3">测试中…</span>
                              ) : isOk ? (
                                <span className="flex items-center gap-1 font-medium text-[var(--color-ok-ink)]">
                                  <span aria-hidden="true">✓</span>
                                  <span>连通正常</span>
                                  {probe.latency_ms > 0 ? (
                                    <span className="text-caption text-ink-3">({probe.latency_ms}ms)</span>
                                  ) : null}
                                </span>
                              ) : probe ? (
                                <span className="flex items-center gap-1 font-medium text-danger">
                                  <span aria-hidden="true">✕</span>
                                  <span>{simplifyProbeError(probe.fail_reason)}</span>
                                </span>
                              ) : (
                                <span className="text-caption text-ink-3">等待检测</span>
                              )}
                              <button
                                type="button"
                                className="text-caption text-brand hover:underline disabled:opacity-50"
                                disabled={probingKeys || !validCustomURL(values.url)}
                                onClick={() => void probeOneKey(k, true)}
                              >
                                重测
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                    {!hasPassedKey && !probingKeys ? (
                      <p className="text-caption text-warn-ink">至少一个 Key 连通后才能上架。</p>
                    ) : null}
                  </div>
                ) : null}
                {trust?.trust === 'blocked' ? (
                  <p className="text-meta leading-5 text-danger" role="alert">
                    {page.trust.blocked}
                  </p>
                ) : trust?.trust === 'watch' || trust?.trust === 'unlisted' ? (
                  <p className="text-meta leading-5 text-warn-ink" role="status">
                    {trust.trust === 'watch' ? page.trust.watch : page.trust.unlisted}
                  </p>
                ) : null}

                {existingGroup ? (
                  <div className="glass-inset px-4 py-3">
                    <h3 className="text-meta font-semibold text-ink">
                      {page.group.existingTitle}
                    </h3>
                    <p className="mt-1 text-meta leading-5 text-ink-3">
                      {page.group.existingHint(
                        existingGroup.key_count,
                        existingGroup.key_strategy,
                      )}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-4">
                      <label className="flex items-center gap-2 text-meta text-ink">
                        <input type="radio" checked readOnly className="h-4 w-4 accent-brand" />
                        {page.group.join}
                      </label>
                      <label className="flex items-center gap-2 text-meta text-ink-3">
                        <input
                          type="radio"
                          disabled
                          aria-label={page.group.createNew}
                          className="h-4 w-4"
                        />
                        {page.group.createNew}
                      </label>
                    </div>
                    <p className="mt-1 text-caption leading-5 text-ink-3">
                      {page.group.createNewHint}
                    </p>
                  </div>
                ) : null}

                {keys.length > 1 ? (
                  <div>
                    <h3 className="text-meta font-semibold text-ink">
                      {page.group.keyOrderTitle}
                    </h3>
                    <p className="mt-1 text-meta leading-5 text-ink-3">
                      {values.key_strategy === 'primary_backup'
                        ? page.group.orderHint
                        : page.group.weightHint}
                    </p>
                    <ul className="mt-2 space-y-2">
                      {keys.map((key, index) => (
                        <li
                          key={`${index}-${key.slice(-6)}`}
                          className="flex flex-wrap items-center justify-between gap-3 glass-inset px-4 py-2"
                        >
                          <span className="font-mono text-caption text-ink-3">
                            {maskApiKey(key)}
                          </span>
                          {values.key_strategy === 'primary_backup' ? (
                            <Tag>{page.group.order(index + 1)}</Tag>
                          ) : (
                            <label className="flex items-center gap-2 text-meta text-ink-3">
                              {page.group.weight}
                              <Input
                                className="w-24"
                                type="number"
                                min={1}
                                max={10000}
                                aria-label={page.group.weightLabel(index + 1)}
                                value={weights[key] ?? 100}
                                onChange={(event) => {
                                  const parsed = Number(event.target.value)
                                  setWeights((current) => ({
                                    ...current,
                                    [key]: Number.isFinite(parsed) ? parsed : 100,
                                  }))
                                }}
                              />
                            </label>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                  </section>
                </>
              ) : null}
          </div>
        </section>

        <section className="glass p-6">
          <header className="border-b border-line pb-4">
            <h2 className="text-title font-semibold tracking-tight text-ink">
              {page.steps[1]}
            </h2>
            <p className="mt-1 text-meta leading-5 text-ink-3">{page.stepLead[1]}</p>
          </header>
          <div className="space-y-6 pt-5">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h3 className="text-body font-semibold text-ink">{page.models.title}</h3>
                  <p className="mt-1 text-meta text-ink-3">{page.models.lead}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-meta text-ink-3">{page.models.batchLabel}</span>
                  <MultiplierSlider
                    aria-label={page.models.batchLabel}
                    value={batchMultiplier}
                    onChange={(_val, text) => {
                      setBatchMultiplier(text)
                      setBatchApplied(false)
                    }}
                  />
                  <Button variant="secondary" size="sm" onClick={applyBatchMultiplier}>
                    {page.models.applyAll}
                  </Button>
                  {batchApplied ? (
                    <span className="text-meta text-brand-ink" role="status">
                      {page.models.applied}
                    </span>
                  ) : null}
                </div>
              </div>

              {values.models.length === 0 ? (
                <div className="rounded-md border border-brand/40 bg-brand-soft p-3 text-meta text-ink-2">
                  从模型池里勾选你的 Key 能用的模型
                </div>
              ) : null}

              {probingKeys ? (
                <div className="flex items-center gap-2" aria-busy="true" aria-live="polite">
                  <Skeleton className="h-4 w-4 rounded-full" />
                  <span className="text-meta text-ink-3">{page.models.loading}</span>
                </div>
              ) : (!probed && !isWB) ||
                (upstreamOptions.length === 0 && poolOptions.length === 0) ? (
                <p className="text-meta leading-5 text-warn-ink" role="status">
                  {page.models.noModels}
                </p>
              ) : (
                <ChannelModelsEditor
                  upstream={upstreamOptions}
                  pool={poolOptions}
                  coefficients={recognition?.coefficients ?? wbCatalog?.coefficients}
                  onFetchUpstream={() => void probeAllKeys(true)}
                  fetching={probingKeys}
                  value={values.models.map(
                    (model): SellerModelConfig => ({
                      model,
                      upstream_model: aliasFor(model),
                      multiplier_milli: multipliers[model] ?? DEFAULT_MULTIPLIER_MILLI,
                    }),
                  )}
                  onChange={(next) => {
                    form.setValue(
                      'models',
                      next.map((c) => c.model),
                      { shouldValidate: true, shouldDirty: true },
                    )
                    setMultipliers((current) => {
                      const updated = { ...current }
                      for (const c of next) updated[c.model] = c.multiplier_milli
                      return updated
                    })
                    setUpstreamAliases((current) => {
                      const updated = { ...current }
                      for (const c of next) updated[c.model] = c.upstream_model
                      return updated
                    })
                  }}
                />
              )}
              {Object.keys(keyProbes).length < keys.length && !probingKeys ? (
                <p className="text-meta text-ink-3" role="status">
                  {page.models.partial}
                </p>
              ) : null}
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  loading={probingKeys}
                  onClick={() => void probeAllKeys(true)}
                >
                  {probingKeys ? page.verify.rechecking : page.verify.recheck}
                </Button>
              </div>
              {new Set(values.models.map((model) => multipliers[model])).size > 1 ? (
                <p className="text-meta leading-5 text-warn-ink" role="status">
                  {page.models.mixedMultiplier}
                </p>
              ) : null}
              {form.formState.errors.models?.message ? (
                <p className="text-meta text-danger" role="alert">
                  {form.formState.errors.models.message}
                </p>
              ) : null}

              {/* Collapsed Advanced Section */}
              <details
                className="group border-t border-line pt-4"
                open={advancedOpen}
                onToggle={(e) => setAdvancedOpen((e.target as HTMLDetailsElement).open)}
              >
                <summary className="flex cursor-pointer select-none items-center justify-between text-meta font-medium text-ink hover:text-brand-ink">
                  <span>高级选填（并发限制、限额、时段与请求头等）</span>
                  <span className="text-caption text-ink-3 transition-transform group-open:rotate-180">▼</span>
                </summary>
                <div className="mt-4 space-y-6">
                  <div>
                    <h4 className="text-meta font-medium text-ink">{page.limits.title}</h4>
                    <p className="mt-0.5 text-meta text-ink-3">{page.limits.lead}</p>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-3">
                    <Field
                      label={page.limits.concurrency}
                      htmlFor="listing-concurrency"
                      hint={page.limits.concurrencyHint}
                      error={form.formState.errors.concurrency?.message}
                    >
                      <Input
                        id="listing-concurrency"
                        type="number"
                        min={1}
                        max={1000}
                        {...form.register('concurrency', { valueAsNumber: true })}
                      />
                    </Field>
                    <Field
                      label={page.limits.rpm}
                      htmlFor="listing-rpm"
                      hint={page.limits.rpmHint}
                      error={form.formState.errors.rpm?.message}
                    >
                      <Input
                        id="listing-rpm"
                        type="number"
                        min={0}
                        max={1_000_000}
                        {...form.register('rpm', { valueAsNumber: true })}
                      />
                    </Field>
                    <Field
                      label={page.limits.dailyCap}
                      htmlFor="listing-daily-cap"
                      hint={page.limits.dailyCapHint}
                      error={form.formState.errors.daily_cap_yuan?.message}
                    >
                      <Input
                        id="listing-daily-cap"
                        inputMode="decimal"
                        {...form.register('daily_cap_yuan')}
                      />
                    </Field>
                  </div>

                  <div className="border-t border-line pt-4">
                    <h4 className="text-meta font-medium text-ink">{page.limits.hoursTitle}</h4>
                    <p className="mt-1 text-meta text-ink-3">{page.limits.hoursLead}</p>
                    <div className="mt-3 grid gap-3">
                      {DAY_KEYS.map((day) => (
                        <AvailabilityGroup
                          key={day}
                          day={day}
                          label={page.limits.dayTypes[day]}
                          register={form.register}
                          error={
                            form.formState.errors.availability?.[day]?.secondEnd?.message ??
                            form.formState.errors.availability?.[day]?.firstEnd?.message
                          }
                        />
                      ))}
                    </div>
                    {!flatHours.any ? (
                      <p className="mt-2 text-meta text-ink-3">{page.limits.noHours}</p>
                    ) : null}
                  </div>

                  {requiresPlanTerms ? (
                    <div className="rounded-md border border-brand/25 bg-brand-soft px-4 py-3">
                      <h4 className="text-meta font-medium text-ink">{page.plan.title}</h4>
                      <p className="mt-1 text-meta leading-5 text-ink-2">{page.plan.windows}</p>
                      {quotaWindowText ? (
                        <p className="mt-1 text-meta leading-5 text-ink-2">{quotaWindowText}</p>
                      ) : null}
                      {matchedVendor?.terms_url ? (
                        <a
                          href={matchedVendor.terms_url}
                          target="_blank"
                          rel="noreferrer"
                          className="mt-1 inline-block text-meta text-brand-ink underline"
                        >
                          {page.plan.termsLink}
                        </a>
                      ) : null}
                      <label className="mt-3 flex items-start gap-2 text-meta text-ink">
                        <input
                          type="checkbox"
                          className="mt-0.5 h-4 w-4 shrink-0 accent-brand"
                          {...form.register('plan_terms_accepted')}
                        />
                        <span>{page.plan.terms}</span>
                      </label>
                      <p className="mt-1 pl-6 text-meta leading-5 text-ink-3">
                        {page.plan.termsHint}
                      </p>
                      {!values.plan_terms_accepted ? (
                        <p className="mt-1 pl-6 text-meta text-warn-ink" role="status">
                          {page.plan.required}
                        </p>
                      ) : null}
                    </div>
                  ) : null}

                  <fieldset className="border-t border-line pt-4">
                    <legend className="text-meta font-medium text-ink">
                      {page.advanced.keyPolicy}
                    </legend>
                    <p className="mt-1 text-meta text-ink-3">{page.advanced.keyPolicyHint}</p>
                    <div className="mt-2 flex flex-wrap gap-4">
                      <label className="flex items-center gap-2 text-meta text-ink">
                        <input
                          type="radio"
                          value="weighted"
                          className="h-4 w-4 accent-brand"
                          {...form.register('key_strategy')}
                        />
                        {page.advanced.weighted}
                      </label>
                      <label className="flex items-center gap-2 text-meta text-ink">
                        <input
                          type="radio"
                          value="primary_backup"
                          className="h-4 w-4 accent-brand"
                          {...form.register('key_strategy')}
                        />
                        {page.advanced.primaryBackup}
                      </label>
                    </div>
                  </fieldset>

                  <div>
                    <label className="flex items-center gap-2 text-meta font-medium text-ink">
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-brand"
                        {...form.register('affinity')}
                      />
                      {page.advanced.affinity}
                    </label>
                    <p className="mt-1 pl-6 text-meta text-ink-3">
                      {page.advanced.affinityHint}
                    </p>
                  </div>

                  <div className="border-t border-line pt-4">
                    <h4 className="text-meta font-medium text-ink">{page.advanced.headers}</h4>
                    {trust?.trust === 'unlisted' ? (
                      <Field
                        label={page.advanced.headers}
                        htmlFor="new-listing-headers"
                        hint={page.advanced.headersHint}
                        error={form.formState.errors.headers?.message}
                      >
                        <textarea
                          id="new-listing-headers"
                          rows={3}
                          spellCheck={false}
                          placeholder={'X-Custom-Header: value'}
                          className="w-full rounded-md border border-line-strong bg-surface/85 backdrop-blur-md px-4 py-3 font-mono text-body text-ink transition-colors placeholder:text-ink-3 focus:border-brand/60 focus:bg-surface focus:outline-none focus:ring-[3px] focus:ring-brand/20 aria-[invalid=true]:border-danger"
                          {...form.register('headers')}
                        />
                      </Field>
                    ) : (
                      <p className="mt-2 text-meta text-ink-3">{page.advanced.headersLocked}</p>
                    )}
                  </div>

                  <div className="border-t border-line pt-4">
                    <h4 className="text-meta font-medium text-ink">
                      {page.advanced.endpoints}
                    </h4>
                    <p className="mt-1 text-meta text-ink-3">
                      {page.advanced.endpointsHint}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-4">
                      {(['openai_chat', 'openai_responses', 'anthropic_messages'] as const).map(
                        (endpoint) => (
                          <label
                            key={endpoint}
                            className="flex items-center gap-2 text-meta text-ink"
                          >
                            <input
                              type="checkbox"
                              checked={manualEndpoints.includes(endpoint)}
                              onChange={(event) => {
                                setManualEndpoints((current) =>
                                  event.target.checked
                                    ? [...current, endpoint]
                                    : current.filter((item) => item !== endpoint),
                                )
                              }}
                              className="h-4 w-4 accent-brand"
                            />
                            {endpointLabel(endpoint)}
                          </label>
                        ),
                      )}
                    </div>
                  </div>
                </div>
              </details>
          </div>
        </section>

        <section className="glass p-6">
          <header className="flex flex-wrap items-end justify-between gap-3 border-b border-line pb-4">
            <div>
              <h2 className="text-title font-semibold tracking-tight text-ink">
                {page.steps[2]}
              </h2>
              <p className="mt-1 text-meta leading-5 text-ink-3">{page.stepLead[2]}</p>
            </div>
            {!isWB ? (
              <div className="flex items-center gap-2">
                <span className="text-meta tabular-nums text-ink-3">
                  {page.verify.passed(passedCount, verification.length)}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={probingKeys}
                  onClick={() => void probeAllKeys(true, values.models)}
                >
                  {probingKeys ? page.verify.rechecking : page.verify.recheck}
                </Button>
              </div>
            ) : null}
          </header>
          <div className="space-y-5 pt-5">
              {isWB ? (
                <p className="text-meta leading-5 text-ink-3">{page.wb.verifyNote}</p>
              ) : keys.length === 0 || values.models.length === 0 ? (
                <p className="text-meta text-ink-3">{page.verify.noSelection}</p>
              ) : (
                <Table minWidth={760} size="compact">
                  <TableHead>
                    <TableRow>
                      <TableHeaderCell>{page.verify.columns.key}</TableHeaderCell>
                      <TableHeaderCell>{page.verify.columns.model}</TableHeaderCell>
                      <TableHeaderCell>{page.verify.columns.endpoint}</TableHeaderCell>
                      <TableHeaderCell>{page.verify.columns.result}</TableHeaderCell>
                      <TableHeaderCell>{page.verify.columns.reason}</TableHeaderCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {verification.map((cell: VerificationCell) => (
                      <TableRow key={`${cell.key}|${cell.model}|${cell.endpoint}`}>
                        <TableCell className="font-mono text-meta">
                          {maskApiKey(cell.key)}
                        </TableCell>
                        <TableCell className="font-mono text-meta"><ModelName model={cell.model} vendor={matchedVendor?.id} size="sm" /></TableCell>
                        <TableCell>{endpointLabel(cell.endpoint)}</TableCell>
                        <TableCell>
                          <Tag tone={cell.ok ? 'brand' : 'danger'} dot>
                            {cell.ok ? page.verify.pass : page.verify.fail}
                          </Tag>
                        </TableCell>
                        <TableCell className="text-meta text-ink-3">
                          {cell.ok
                            ? '—'
                            : probeErrors[cell.key] ||
                              cell.failReason ||
                              page.verify.notProbed}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
              <p className="text-meta leading-5 text-ink-3">{page.verify.endpointNote}</p>

              <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
                <Button
                  onClick={publishPassing}
                  loading={create.isPending}
                  disabled={!canSubmit(snapshot) || !hasPassingModels}
                  title={!hasPassingModels ? page.verify.nothingPassed : undefined}
                >
                  {create.isPending ? page.verify.creating : page.verify.publishPassing}
                </Button>
                <Button
                  variant="secondary"
                  onClick={keepAsDraft}
                  disabled={!canSubmit(snapshot) || create.isPending}
                >
                  {page.verify.keepDraft}
                </Button>
              </div>
              <p className="text-meta leading-5 text-ink-3">{page.verify.publishHint}</p>
              <p className="text-meta leading-5 text-ink-3">{page.verify.draftHint}</p>

          {duplicate ? (
            duplicate.kind === 'own' ? (
              <div
                className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-warn/30 bg-warn/10 px-4 py-3"
                role="alert"
              >
                <p className="text-meta leading-5 text-warn-ink">
                  {duplicate.listingId
                    ? page.duplicate.own(duplicate.listingId)
                    : copy.pages.sellerCommon.errors.duplicateKeyOwn}
                </p>
                {duplicate.listingId ? (
                  <Link
                    to="/console/listings/$id"
                    params={{ id: String(duplicate.listingId) }}
                    className="text-meta font-medium text-brand-ink underline"
                  >
                    {page.duplicate.ownLink}
                  </Link>
                ) : (
                  <Link
                    to="/console/listings"
                    className="text-meta font-medium text-brand-ink underline"
                  >
                    {page.duplicate.ownLink}
                  </Link>
                )}
              </div>
            ) : (
              <p className="mt-4 text-meta text-danger" role="alert">
                {page.duplicate.other}
              </p>
            )
          ) : submitError ? (
            <p className="mt-4 text-meta text-danger" role="alert">
              {submitError}
            </p>
          ) : null}
          </div>
        </section>
      </form>
    </>
  )
}
