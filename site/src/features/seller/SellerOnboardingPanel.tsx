import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'

import { copy } from '@/copy'
import { Button, Empty, Tag, useToast } from '@/ui'

import { meQuery, postOnboarding, type MeResponse, type OnboardingInput } from './api'
import { notify } from './components'
import { sellerErrorMessage } from './errors'

const page = copy.pages.sellerOnboarding

/**
 * Agreement step of the share page. Once a seller is active the same route
 * renders the channel list instead, so there is no separate 开通 page.
 */
export function SellerOnboardingPanel() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const { data } = useQuery(meQuery())
  const seller = data?.seller
  const [accepted, setAccepted] = useState(false)

  const mutation = useMutation({
    mutationFn: (input: OnboardingInput) => postOnboarding(input),
    onSuccess: (response) => {
      queryClient.setQueryData<MeResponse>(meQuery().queryKey, (old) =>
        old ? { ...old, seller: response.seller } : old,
      )
      void queryClient.invalidateQueries({ queryKey: meQuery().queryKey })
      void queryClient.invalidateQueries({ queryKey: ['marketplace', 'seller'] })
      notify(toast, { title: copy.pages.sellerCommon.toast.saved, tone: 'success' })
    },
  })

  if (!seller) return null

  const blocked = seller.exists && (seller.status === 'banned' || seller.status === 'closed')
  const signed = seller.progress.agreement_signed
  const errorText = mutation.isError ? sellerErrorMessage(mutation.error) : null

  function submit(input: OnboardingInput) {
    mutation.reset()
    mutation.mutate(input)
  }

  return (
    <>
      {blocked ? (
        <Empty
          className="mt-6"
          title={page.blocked.title}
          reason={page.blocked.reason}
          next={page.blocked.next}
        />
      ) : (
        <>
          {!signed ? (
            <section className="mt-6 glass p-6">
              <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-4">
                <h2 className="text-title font-semibold tracking-tight text-ink">
                  {page.agreement.title}
                </h2>
                <Tag>{page.agreement.version}</Tag>
              </header>

              <div className="space-y-5 pt-5">
                <p className="text-meta text-ink-3">{page.agreement.hint}</p>

                <ol className="divide-y divide-line/70 border-y border-line">
                  {page.agreement.clauses.map((clause) => (
                    <li key={clause.title} className="py-3.5">
                      <h3 className="text-meta font-medium text-ink">{clause.title}</h3>
                      <p className="mt-1 text-meta leading-6 text-ink-3">{clause.body}</p>
                    </li>
                  ))}
                </ol>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="flex cursor-pointer items-start gap-2 text-meta text-ink">
                    <input
                      type="checkbox"
                      checked={accepted}
                      onChange={(event) => setAccepted(event.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-brand"
                    />
                    <span>{page.agreement.checkbox}</span>
                  </label>
                  <span className="flex items-center gap-4">
                    <Link
                      to="/agreement"
                      className="text-meta text-brand underline-offset-4 hover:underline"
                    >
                      {copy.footer.terms}
                    </Link>
                    <Link
                      to="/privacy"
                      className="text-meta text-brand underline-offset-4 hover:underline"
                    >
                      {copy.footer.privacy}
                    </Link>
                  </span>
                </div>

                {errorText ? (
                  <p className="text-meta text-danger" role="alert">
                    {errorText}
                  </p>
                ) : null}

                <div className="flex justify-end border-t border-line pt-4">
                  <Button
                    disabled={!accepted}
                    loading={mutation.isPending}
                    onClick={() => submit({ agreement_version: 'v1' })}
                  >
                    {mutation.isPending ? page.agreement.submitting : page.agreement.submit}
                  </Button>
                </div>
              </div>
            </section>
          ) : null}

        </>
      )}
    </>
  )
}
