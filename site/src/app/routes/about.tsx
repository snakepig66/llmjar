import { Link, createFileRoute } from '@tanstack/react-router'

import { copy } from '@/copy'
import { PageHeader, buttonClasses } from '@/ui'

export const Route = createFileRoute('/about')({
  component: AboutPage,
})

const page = copy.pages.about

/**
 * Public trust page: explains the verification, canary, patrol and escrow
 * mechanisms that already run in the marketplace backend. Every claim here is
 * tied to a running mechanism (jobs.go canary thresholds, the verify probe
 * pipeline, T+7 maturity in the ledger) — keep the copy honest when those
 * change.
 */
export function AboutPage() {
  return (
    <div className="mx-auto max-w-[1200px] px-5 py-10">
      <PageHeader title={page.title} lead={page.lead} />

      <section className="mt-10">
        <h2 className="text-title font-semibold tracking-tight text-ink">{page.layersTitle}</h2>
        <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
          {page.layers.map((layer, index) => (
            <article key={layer.title} className="card p-5">
              <div className="flex items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand/10 text-meta font-semibold text-brand-ink"
                >
                  {index + 1}
                </span>
                <h3 className="text-body font-semibold text-ink">{layer.title}</h3>
              </div>
              <p className="mt-3 text-meta leading-6 text-ink-2">{layer.body}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="mt-10 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <article className="glass p-5 sm:p-6">
          <h2 className="text-body font-semibold text-ink">{page.billingTitle}</h2>
          <p className="mt-2.5 text-meta leading-6 text-ink-2">{page.billingBody}</p>
        </article>
        <article className="glass p-5 sm:p-6">
          <h2 className="text-body font-semibold text-ink">{page.routingTitle}</h2>
          <p className="mt-2.5 text-meta leading-6 text-ink-2">{page.routingBody}</p>
        </article>
      </section>

      <div className="mt-10 flex flex-wrap items-center gap-3">
        <Link to="/models" className={buttonClasses('primary', 'md')}>
          {page.ctaModels}
        </Link>
        <Link to="/docs" className={buttonClasses('secondary', 'md')}>
          {page.ctaDocs}
        </Link>
      </div>
    </div>
  )
}
