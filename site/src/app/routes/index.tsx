import { useQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { useId, useMemo, useState } from 'react'

import { copy } from '@/copy'
import { publicStatsQuery, squareModelsQuery } from '@/features/market/api'
import { CodeBlock } from '@/features/market/code-block'
import { CopyButton } from '@/features/market/copy-button'
import { formatCount } from '@/features/market/format'
import { originVendorOf } from '@/features/market/model-table'
import { modelLogo, withLogoVersion } from '@/features/market/model-logo'
import { PublicLivePanel } from '@/features/market/public-live'
import { QueryError } from '@/features/market/query-error'
import { currentBaseUrl } from '@/features/market/url'
import { vendorLabel, vendorLogo } from '@/features/market/vendors'
import { formatYuan } from '@/lib/money'
import { Empty, StatusDot, buttonClasses } from '@/ui'

export const Route = createFileRoute('/')({
  component: HomePage,
})

const CONTAINER = 'mx-auto w-full max-w-[1240px] px-5 sm:px-6'
const SECTION = 'py-16 sm:py-20 lg:py-[104px]'

/**
 * Shipped vendor marks. The logo wall only renders vendors that actually
 * appear in the square payload, so no empty or invented logos are shown.
 */
const LOGO_VENDORS: { key: string; label: string; logo: string; match: RegExp }[] = [
  { key: 'deepseek', label: 'DeepSeek', logo: '/vendors/deepseek.svg', match: /deepseek/i },
  { key: 'zhipu', label: '智谱', logo: '/vendors/zhipu.svg', match: /zhipu|bigmodel|glm/i },
  { key: 'qwen', label: '千问', logo: '/vendors/qwen.svg', match: /qwen|alibaba|dashscope|aliyun/i },
  { key: 'kimi', label: 'Kimi', logo: '/vendors/kimi.svg', match: /moonshot|kimi/i },
  { key: 'minimax', label: 'MiniMax', logo: '/vendors/minimax.svg', match: /minimax/i },
  { key: 'doubao', label: '豆包', logo: '/vendors/doubao.svg', match: /doubao|volc|bytedance/i },
]

const ROUTING_NODES = [
  { label: 'DeepSeek', logo: '/vendors/deepseek.svg' },
  { label: 'Claude', logo: '/vendors/claude.svg' },
  { label: 'OpenAI', logo: '/vendors/openai.svg' },
  { label: 'Gemini', logo: '/vendors/gemini.svg' },
]

function RoutingTopologyDiagram() {
  return (
    <div className="relative overflow-hidden rounded-2xl border border-line bg-[#fafcff] p-4 sm:p-5">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_right,rgb(226_232_240/0.55)_1px,transparent_1px),linear-gradient(to_bottom,rgb(226_232_240/0.55)_1px,transparent_1px)] bg-[size:28px_28px] opacity-65"
      />
      <div className="relative flex flex-col items-center justify-between gap-3 sm:flex-row sm:gap-0">
        <div className="shrink-0 rounded-xl border border-line bg-white px-3.5 py-2 text-meta font-medium text-ink shadow-[0_2px_8px_rgba(15,23,42,0.05)]">
          您的应用 Key
        </div>

        <svg
          width="44"
          height="16"
          viewBox="0 0 44 16"
          fill="none"
          aria-hidden="true"
          className="hidden shrink-0 sm:block"
        >
          <path d="M0 8H40" stroke="#94a3b8" strokeOpacity="0.6" strokeWidth="1.5" />
          <path d="M36 4L41 8L36 12" stroke="#3b5bff" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>

        <div className="shrink-0 rounded-xl bg-[linear-gradient(135deg,#4e6eff_0%,#3b5bff_55%,#2641d4_100%)] px-4 py-2 text-meta font-semibold text-white shadow-[0_10px_24px_-6px_rgba(59,91,255,0.55)] ring-1 ring-white/25">
          LLMJar 智能路由
        </div>

        <svg
          width="52"
          height="132"
          viewBox="0 0 52 132"
          fill="none"
          aria-hidden="true"
          className="hidden shrink-0 sm:block"
        >
          <path d="M0 66 C22 66, 22 15, 52 15" stroke="#3b5bff" strokeOpacity="0.45" strokeWidth="1.5" />
          <path d="M0 66 C24 66, 24 49, 52 49" stroke="#3b5bff" strokeOpacity="0.45" strokeWidth="1.5" />
          <path d="M0 66 C24 66, 24 83, 52 83" stroke="#3b5bff" strokeOpacity="0.45" strokeWidth="1.5" />
          <path d="M0 66 C22 66, 22 117, 52 117" stroke="#3b5bff" strokeOpacity="0.45" strokeWidth="1.5" />
        </svg>

        <div className="grid w-full grid-cols-2 gap-2 sm:w-[116px] sm:grid-cols-1">
          {ROUTING_NODES.map((node) => (
            <div
              key={node.label}
              className="flex items-center gap-2 rounded-xl border border-line bg-white px-3 py-1.5 text-caption font-medium text-ink shadow-[0_1px_3px_rgba(15,23,42,0.04)]"
            >
              <img
                src={withLogoVersion(node.logo)}
                alt=""
                aria-hidden="true"
                width={16}
                height={16}
                className="h-4 w-4 shrink-0 object-contain"
              />
              <span>{node.label}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function MiniPulse({ index }: { index: number }) {
  const paths = [
    'M2 14 C7 14, 9 5, 14 7 C19 9, 22 14, 28 10 C34 6, 37 3, 43 7 C49 11, 53 4, 62 2',
    'M2 12 C8 8, 12 15, 18 12 C24 9, 28 4, 34 8 C40 12, 46 6, 52 3 C56 2, 59 5, 62 3',
    'M2 15 C8 11, 13 13, 19 8 C25 3, 30 11, 36 7 C42 3, 48 9, 54 5 C58 3, 60 4, 62 2',
    'M2 13 C9 15, 13 6, 20 8 C27 10, 31 14, 38 7 C45 2, 50 8, 56 4 C59 2, 61 3, 62 2',
  ]
  return (
    <svg width="64" height="18" viewBox="0 0 64 18" fill="none" aria-hidden="true" className="hidden shrink-0 sm:block">
      <path
        d={paths[index % paths.length]}
        stroke="#16a34a"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function FaqItem({ question, answer }: { question: string; answer: string }) {
  const [open, setOpen] = useState(false)
  const panelId = useId()

  return (
    <div className="border-b border-line">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((value) => !value)}
          className="flex w-full items-center justify-between gap-4 py-5 text-left text-body font-medium text-ink transition-colors hover:text-brand"
        >
          <span>{question}</span>
          <span aria-hidden="true" className="text-h3 leading-none text-ink-3">
            {open ? '−' : '+'}
          </span>
        </button>
      </h3>
      {open ? (
        <p id={panelId} className="pb-5 pr-8 text-body leading-6 text-ink-2">
          {answer}
        </p>
      ) : null}
    </div>
  )
}

export function HomePage() {
  const home = copy.pages.home
  const stats = useQuery(publicStatsQuery())
  const models = useQuery(squareModelsQuery())

  // "热门" has no public traffic number; listing_count is the only public
  // popularity proxy, so the strip is ordered by supply and then by model id.
  const top = useMemo(() => {
    return [...(models.data ?? [])]
      .filter((m) => (m.channel_count ?? 0) > 0 && (m.listing_count ?? 0) > 0)
      .sort((a, b) => b.listing_count - a.listing_count || a.model.localeCompare(b.model))
      .slice(0, 6)
  }, [models.data])

  const sampleModel = top[0]?.model ?? 'deepseek-flash'
  const baseUrl = currentBaseUrl()

  const logoVendors = useMemo(() => {
    const data = models.data
    if (!data || data.length === 0) return []
    return LOGO_VENDORS.filter((vendor) =>
      data.some(
        (model) => vendor.match.test(model.origin_vendor) || vendor.match.test(model.vendor),
      ),
    )
  }, [models.data])

  // §0：没有可调用模型时整条数据条隐藏，不出「0 / —」这种占位观感的数字。
  const callableModels = stats.data
    ? (stats.data.callable_models ?? stats.data.models_on_sale)
    : 0
  const statItems =
    stats.data && callableModels > 0
      ? [
          { value: formatCount(callableModels), label: home.stats.models },
          { value: formatCount(stats.data.today_requests), label: home.stats.callsToday },
        ]
      : []

  const headlineSplit = home.headline.split('全网大模型')

  return (
    <div>
      <section className="relative overflow-hidden">
        <div className="relative mx-auto w-full max-w-[1240px] px-5 pb-14 pt-12 sm:px-6 sm:pb-16 sm:pt-16 lg:pt-20">
          <div className="mx-auto max-w-[840px] text-center">
            <div className="inline-flex items-center gap-2 rounded-full border border-line bg-white/90 px-3.5 py-1 text-caption font-medium text-ink-2 shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
              <span className="text-brand" aria-hidden="true">✦</span>
              <span>{home.kicker} · 失败不计费</span>
            </div>

            <h1 className="mt-5 text-[34px] font-semibold leading-[1.16] tracking-[-0.03em] text-ink sm:text-display">
              {headlineSplit.length === 2 ? (
                <>
                  <span>{headlineSplit[0]}</span>
                  <span className="inline-block whitespace-nowrap bg-[linear-gradient(135deg,#0b0f19_0%,#3b5bff_65%,#2563eb_100%)] bg-clip-text text-transparent">
                    全网大模型
                  </span>
                  {headlineSplit[1]}
                </>
              ) : (
                home.headline
              )}
            </h1>

            <p className="mx-auto mt-4 max-w-[760px] text-balance text-title leading-7 text-ink-2">
              {home.lead}
            </p>

            <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
              <Link to="/register" className={buttonClasses('primary', 'lg', 'rounded-full px-7')}>
                {home.ctaStart}
              </Link>
              <Link to="/models" className={buttonClasses('secondary', 'lg', 'rounded-full px-7')}>
                {copy.actions.browseModels}
              </Link>
            </div>

            {statItems.length > 0 ? (
              <div className="mx-auto mt-8 inline-flex flex-wrap items-center justify-center gap-x-8 gap-y-3 rounded-full border border-line bg-white/90 px-6 py-2.5 shadow-[0_2px_10px_rgba(15,23,42,0.04)]">
                {statItems.map((item) => (
                  <div key={item.label} className="flex items-baseline gap-2">
                    <div className="text-title font-semibold tracking-tight tabular-nums text-brand-ink">
                      {item.value}
                    </div>
                    <div className="text-meta text-ink-3">{item.label}</div>
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          {/* Signature 2-Column Flagship Bento Stage */}
          <div className="stage-card mx-auto mt-10 max-w-[1160px] p-4 sm:mt-12 sm:p-6">
            <div className="grid gap-6 lg:grid-cols-[1.08fr_1fr]">
              {/* Left: Smart Routing Topology + Code Terminal */}
              <div className="flex min-w-0 flex-col gap-4">
                <RoutingTopologyDiagram />

                <div className="flex min-w-0 flex-1 flex-col rounded-2xl border border-line bg-[#f8fafd] p-2.5">
                  <div className="flex items-center justify-between gap-3 px-2 py-1">
                    <span className="shrink-0 text-caption font-medium text-ink-3">
                      {home.baseUrlLabel}
                    </span>
                    <div className="flex min-w-0 items-center gap-1">
                      <code className="truncate font-mono text-caption tabular-nums text-ink">
                        {baseUrl}/v1
                      </code>
                      <CopyButton text={`${baseUrl}/v1`} />
                    </div>
                  </div>
                  <CodeBlock
                    tabs={[
                      { key: 'curl', label: home.examples.labels.curl, code: home.firstCurl(baseUrl, sampleModel) },
                      { key: 'python', label: home.examples.labels.python, code: home.examples.python(baseUrl, sampleModel) },
                      { key: 'node', label: home.examples.labels.node, code: home.examples.node(baseUrl, sampleModel) },
                    ]}
                    className="mt-1.5 flex-1 rounded-xl"
                  />
                </div>
              </div>

              {/* Right: Live Model Ticker Panel */}
              <div className="flex min-w-0 flex-col justify-between rounded-2xl border border-line bg-[#fafcff] p-4 sm:p-5">
                <div>
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h2 className="text-title font-semibold tracking-tight text-ink">
                        {home.topTitle}
                      </h2>
                      <p className="mt-0.5 text-caption text-ink-3">{home.topLead}</p>
                    </div>
                    <Link
                      to="/models"
                      className="shrink-0 text-meta font-medium text-brand hover:text-brand-hover hover:underline"
                    >
                      {home.viewAll} →
                    </Link>
                  </div>

                  <div className="mt-4 space-y-2.5">
                    {models.isError ? (
                      <QueryError
                        title={home.topErrorTitle}
                        reason={home.topErrorReason}
                        onRetry={() => void models.refetch()}
                        retrying={models.isFetching}
                      />
                    ) : models.isPending ? (
                      Array.from({ length: 4 }, (_, index) => (
                        <div
                          key={index}
                          className="h-14 animate-pulse rounded-xl border border-line bg-white"
                          aria-hidden="true"
                        />
                      ))
                    ) : top.length === 0 ? (
                      <Empty
                        title={home.topEmptyTitle}
                        reason={home.topEmptyReason}
                        next={home.topEmptyNext}
                        action={
                          <Link to="/share" className={buttonClasses('secondary', 'sm')}>
                            {copy.actions.becomeSeller}
                          </Link>
                        }
                      />
                    ) : (
                      top.map((model, index) => {
                        const origin = originVendorOf(model)
                        const logo = modelLogo(model.model) || vendorLogo(origin)
                        const flat = model.prices.flat
                        const officialOnly =
                          model.buyer_price_source === 'official' || model.listing_count === 0
                        return (
                          <Link
                            key={model.model}
                            to="/models/$id"
                            params={{ id: model.model }}
                            className="group flex items-center justify-between gap-3 rounded-xl border border-line bg-white px-3.5 py-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-[border-color,box-shadow,transform] hover:-translate-y-0.5 hover:border-brand/35 hover:shadow-[0_10px_24px_-12px_rgba(59,91,255,0.22)]"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              {logo ? (
                                <img
                                  src={withLogoVersion(logo)}
                                  alt=""
                                  aria-hidden="true"
                                  width={24}
                                  height={24}
                                  className="h-6 w-6 shrink-0 object-contain"
                                />
                              ) : (
                                <span
                                  aria-hidden="true"
                                  className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-brand-soft text-caption font-semibold text-brand-ink"
                                >
                                  {model.model.slice(0, 1).toUpperCase()}
                                </span>
                              )}
                              <div className="min-w-0">
                                <div className="truncate text-body font-medium text-ink transition-colors group-hover:text-brand-ink">
                                  {model.model}
                                </div>
                                <div className="truncate text-caption text-ink-3">
                                  {vendorLabel(origin)}
                                </div>
                              </div>
                            </div>

                            <MiniPulse index={index} />

                            <div className="flex shrink-0 items-center gap-2.5">
                              {officialOnly || !flat ? (
                                <span className="text-caption text-ink-3">暂未开售</span>
                              ) : (
                                <span className="text-meta font-semibold tabular-nums text-ink">
                                  {formatYuan(flat.input_micro_per_mtok)}
                                  <span className="font-normal text-ink-3"> / M</span>
                                </span>
                              )}
                              <StatusDot level={model.metrics?.status ?? 'unknown'} />
                            </div>
                          </Link>
                        )
                      })
                    )}
                  </div>
                </div>

                <div className="mt-4 space-y-1 border-t border-line pt-3">
                  <p className="text-caption text-ink-3">{copy.pages.models.priceNote}</p>
                  <p className="text-caption text-ink-3">{home.stepsCurlNote}</p>
                </div>
              </div>
            </div>
          </div>

          <PublicLivePanel />

          {logoVendors.length > 0 ? (
            <div data-testid="vendor-logo-wall" className="mx-auto mt-14 max-w-[880px] text-center">
              <p className="text-meta text-ink-3">{home.logoWall.title}</p>
              <ul
                aria-label={home.logoWall.aria}
                className="mt-5 flex flex-wrap items-center justify-center gap-x-8 gap-y-4"
              >
                {logoVendors.map((vendor) => (
                  <li key={vendor.key} className="group flex items-center gap-2">
                    <img
                      src={withLogoVersion(vendor.logo)}
                      alt={vendor.label}
                      width={28}
                      height={28}
                      className="h-7 w-7 shrink-0 object-contain transition duration-200 group-hover:scale-105"
                    />
                    <span className="text-meta font-medium text-ink-3 transition-colors group-hover:text-ink">
                      {vendor.label}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </section>

      <section className={SECTION}>
        <div className={CONTAINER}>
          <div className="max-w-[640px]">
            <h2 className="text-h2 font-semibold leading-snug tracking-tight text-ink">
              {home.flow.title}
            </h2>
            <p className="mt-2 text-body leading-6 text-ink-2">{home.flow.hint}</p>
          </div>

          <ol className="mt-10 flex flex-col sm:flex-row">
            {home.flow.items.map((item, index) => (
              <li key={item.title} className="flex flex-1 flex-col sm:flex-row sm:items-start">
                <div className="flex flex-1 gap-3 sm:flex-col">
                  <div className="flex flex-col items-center sm:w-full sm:flex-row">
                    <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full bg-brand" />
                    {index < home.flow.items.length - 1 ? (
                      <span
                        aria-hidden="true"
                        className="my-1.5 w-px flex-1 bg-line-strong sm:my-0 sm:ml-2 sm:h-px sm:w-auto sm:flex-1"
                      />
                    ) : null}
                  </div>
                  <div className="min-w-0 pb-8 sm:mt-3 sm:pb-0 sm:pr-8">
                    <h3 className="text-body font-semibold text-ink">{item.title}</h3>
                    <p className="mt-1 text-meta leading-6 text-ink-2">{item.body}</p>
                  </div>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className={SECTION}>
        <div className={CONTAINER}>
          <div className="max-w-[640px]">
            <h2 className="text-h2 font-semibold leading-snug tracking-tight text-ink">
              {home.audience.title}
            </h2>
            <p className="mt-2 text-body leading-6 text-ink-2">{home.audience.hint}</p>
          </div>

          <div className="mt-10 grid gap-6 md:grid-cols-2">
            {[
              { card: home.audience.buyer, href: '/register' as const, primary: false },
              { card: home.audience.seller, href: '/share' as const, primary: true },
            ].map(({ card, href, primary }) => (
              <div
                key={card.label}
                className="card glass-lift flex flex-col rounded-2xl p-6 sm:p-8"
              >
                <span className="w-fit rounded-full bg-bg-soft px-3 py-1 text-caption font-medium text-ink-2 ring-1 ring-line">
                  {card.label}
                </span>
                <h3 className="mt-4 text-h3 font-semibold tracking-tight text-ink">
                  {card.title}
                </h3>
                <ul className="mt-5 space-y-3">
                  {card.points.map((point) => (
                    <li key={point} className="flex gap-2.5 text-body leading-6 text-ink-2">
                      <span
                        aria-hidden="true"
                        className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-brand"
                      />
                      <span>{point}</span>
                    </li>
                  ))}
                </ul>
                <div className="mt-auto pt-8">
                  <Link
                    to={href}
                    className={
                      primary
                        ? buttonClasses('primary', 'md')
                        : 'text-body font-medium text-brand transition-colors hover:text-brand-hover hover:underline'
                    }
                  >
                    {card.cta}
                    {primary ? null : ' →'}
                  </Link>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className={SECTION}>
        <div className={CONTAINER}>
          <div className="max-w-[640px]">
            <h2 className="text-h2 font-semibold leading-snug tracking-tight text-ink">
              {home.examples.title}
            </h2>
            <p className="mt-2 text-body leading-6 text-ink-2">{home.examples.hint}</p>
          </div>

          <div className="mt-10 grid min-w-0 gap-5 lg:grid-cols-3">
            <div className="min-w-0">
              <CodeBlock
                code={home.firstCurl(baseUrl, sampleModel)}
                label={home.examples.labels.curl}
              />
            </div>
            <div className="min-w-0">
              <CodeBlock
                code={home.examples.python(baseUrl, sampleModel)}
                label={home.examples.labels.python}
              />
            </div>
            <div className="min-w-0">
              <CodeBlock
                code={home.examples.node(baseUrl, sampleModel)}
                label={home.examples.labels.node}
              />
            </div>
          </div>
        </div>
      </section>

      <section className={SECTION}>
        <div className={CONTAINER}>
          <div className="mx-auto max-w-[760px]">
            <h2 className="text-h2 font-semibold leading-snug tracking-tight text-ink">
              {home.faq.title}
            </h2>
            <p className="mt-2 text-body leading-6 text-ink-2">{home.faq.hint}</p>
            <div className="mt-8 border-t border-line">
              {home.faq.items.map((item) => (
                <FaqItem key={item.q} question={item.q} answer={item.a} />
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className={SECTION}>
        <div className={CONTAINER}>
          <div className="max-w-[640px]">
            <h2 className="text-h2 font-semibold leading-snug tracking-tight text-ink">
              {home.steps.title}
            </h2>
            <p className="mt-2 text-body leading-6 text-ink-2">{home.steps.hint}</p>
          </div>

          <ol className="mt-10 grid gap-10 sm:grid-cols-3 sm:gap-8">
            {home.steps.items.map((item, index) => (
              <li key={item.title}>
                <span className="grid h-7 w-7 place-items-center rounded-full bg-brand-soft text-meta font-medium tabular-nums text-brand-ink">
                  {index + 1}
                </span>
                <h3 className="mt-4 text-title font-semibold text-ink">{item.title}</h3>
                <p className="mt-1.5 text-body leading-6 text-ink-2">{item.body}</p>
                {index === 0 ? (
                  <Link
                    to="/register"
                    className="mt-2 inline-block text-body text-brand hover:underline"
                  >
                    {copy.actions.register}
                  </Link>
                ) : null}
                {index === 1 ? (
                  <p className="mt-2 text-body text-ink-2">
                    {home.stepsKeyHint}{' '}
                    <Link to="/console" className="text-brand hover:underline">
                      {home.stepsKeyAction}
                    </Link>
                  </p>
                ) : null}
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="pb-16 sm:pb-20 lg:pb-[120px]">
        <div className={CONTAINER}>
          <div className="stage-card flex flex-col gap-6 rounded-2xl px-6 py-8 sm:flex-row sm:items-center sm:justify-between sm:px-10 sm:py-10">
            <div className="min-w-0">
              <h2 className="text-h3 font-semibold tracking-tight text-ink">{home.seller.title}</h2>
              <p className="mt-2 max-w-[560px] text-body leading-6 text-ink-2">{home.seller.body}</p>
            </div>
            <Link to="/share" className={buttonClasses('primary', 'md', 'shrink-0 rounded-full')}>
              {home.ctaShare}
            </Link>
          </div>
        </div>
      </section>
    </div>
  )
}
