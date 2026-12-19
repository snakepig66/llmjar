/**
 * 卖家控制台 · 提交申请。
 *
 * 认证申请与解封申请需从本人渠道中选择目标（渠道列表复用 sellerListingsQuery）；
 * 新模型申请改为填写模型名称（1..100，提交时 trim + 转小写）。申请说明必填，
 * 最多 1000 个 Unicode 字符。渠道列表加载中/失败/为空时给出提示并禁用对应提交；
 * 渠道为空时仍可提交新模型申请，并给出创建渠道入口。提交成功后 toast、重置
 * 表单、失效全部 ['applications'] 查询并通知页面把列表切回全部/第一页。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'
import { Button, useToast } from '@/ui'
import { TextArea } from '@/features/admin/components'
import { Section } from '@/features/console/components/DataState'
import { Field, Notice, Select, TextInput } from '@/features/console/components/form'
import { runeLength } from '@/features/direct-ip/validation'
import { sellerListingsQuery } from '@/features/seller/api'

import { APPLICATION_QUERY_PREFIX, submitApplication } from '../api'
import { applicationErrorMessage } from '../errors'
import { applicationTypeLabel } from '../labels'
import { APPLICATION_TYPES, type ApplicationType } from '../types'
import {
  validateApplicationForm,
  type ApplicationFormField,
  type ApplicationFormFieldErrors,
  type ApplicationFormState,
} from '../validation'

const page = copy.pages.consoleApplications
const formCopy = page.form

const initialForm: ApplicationFormState = {
  type: 'certification',
  listingId: '',
  model: '',
  message: '',
}

export interface ApplicationFormSectionProps {
  /** 提交成功后通知页面把申请列表切回全部/第一页。 */
  onSubmitted?: () => void
}

export function ApplicationFormSection(props: ApplicationFormSectionProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const listingsQuery = useQuery(sellerListingsQuery())
  const listings = Array.isArray(listingsQuery.data) ? listingsQuery.data : []
  const [form, setForm] = useState<ApplicationFormState>(initialForm)
  const [errors, setErrors] = useState<ApplicationFormFieldErrors>({})

  const mutation = useMutation({
    mutationFn: submitApplication,
    onSuccess: async () => {
      toast.show({ title: formCopy.success, tone: 'success' })
      setForm(initialForm)
      setErrors({})
      await queryClient.invalidateQueries({ queryKey: APPLICATION_QUERY_PREFIX })
      props.onSubmitted?.()
    },
    onError: (error) => {
      toast.show({ title: applicationErrorMessage(error), tone: 'error' })
      if (error instanceof ApiError && (error.status === 409 || error.status === 404)) {
        void queryClient.invalidateQueries({ queryKey: APPLICATION_QUERY_PREFIX })
      }
      if (error instanceof ApiError && error.status === 404) {
        void queryClient.invalidateQueries({ queryKey: ['marketplace', 'seller', 'listings'] })
      }
    },
  })

  function clearErrors(keys: ApplicationFormField[]) {
    setErrors((current) => {
      if (!keys.some((key) => key in current)) return current
      const next = { ...current }
      for (const key of keys) delete next[key]
      return next
    })
  }

  function update<K extends ApplicationFormField>(
    key: K,
    value: ApplicationFormState[K],
  ) {
    setForm((current) => ({ ...current, [key]: value }))
    clearErrors([key])
  }

  function handleTypeChange(next: ApplicationType) {
    setForm((current) => ({ ...current, type: next }))
    clearErrors(['type', 'listingId', 'model'])
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (mutation.isPending || !listingReady) return
    const result = validateApplicationForm(form)
    if (!result.payload) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    mutation.mutate(result.payload)
  }

  const needsListing = form.type !== 'new_model'
  const listingsPending = listingsQuery.isPending
  const listingsError = listingsQuery.isError
  const listingsEmpty = listingsQuery.isSuccess && listings.length === 0
  const listingReady =
    !needsListing || (listingsQuery.isSuccess && listings.length > 0)
  const listingDisabled =
    mutation.isPending || listingsPending || listingsError || listings.length === 0

  return (
    <Section title={formCopy.title} hint={formCopy.hint}>
      {needsListing && listingsError ? (
        <Notice tone="warning" title={formCopy.listingLoadError} className="mb-4">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void listingsQuery.refetch()}
          >
            {formCopy.listingRetry}
          </Button>
        </Notice>
      ) : null}
      {needsListing && listingsEmpty ? (
        <Notice tone="warning" title={formCopy.listingEmptyTitle} className="mb-4">
          <p>{formCopy.listingEmptyReason}</p>
          <p className="mt-2">
            <Link
              to="/console/listings"
              className="font-medium text-brand underline-offset-4 hover:underline"
            >
              {formCopy.listingEmptyAction}
            </Link>
          </p>
        </Notice>
      ) : null}

      <form onSubmit={handleSubmit} noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={formCopy.type}
            htmlFor="application-type"
            hint={formCopy.typeHint}
            error={errors.type}
          >
            <Select
              id="application-type"
              value={form.type}
              disabled={mutation.isPending}
              onChange={(event) => handleTypeChange(event.target.value as ApplicationType)}
            >
              {APPLICATION_TYPES.map((type) => (
                <option key={type} value={type}>
                  {applicationTypeLabel(type)}
                </option>
              ))}
            </Select>
          </Field>

          {form.type === 'new_model' ? (
            <Field
              label={formCopy.model}
              htmlFor="application-model"
              hint={formCopy.modelHint}
              error={errors.model}
            >
              <TextInput
                id="application-model"
                value={form.model}
                placeholder={formCopy.modelPlaceholder}
                autoComplete="off"
                spellCheck={false}
                mono
                invalid={Boolean(errors.model)}
                disabled={mutation.isPending}
                onChange={(event) => update('model', event.target.value)}
              />
            </Field>
          ) : (
            <Field
              label={formCopy.listing}
              htmlFor="application-listing"
              hint={formCopy.listingHint}
              error={errors.listingId}
            >
              <Select
                id="application-listing"
                value={form.listingId}
                disabled={listingDisabled}
                onChange={(event) => update('listingId', event.target.value)}
              >
                <option value="">
                  {listingsPending ? formCopy.listingLoading : formCopy.listingNoneOption}
                </option>
                {listings.map((listing) => (
                  <option key={listing.id} value={String(listing.id)}>
                    {formCopy.listingOption(
                      listing.id,
                      listing.label?.trim() || listing.vendor,
                    )}
                  </option>
                ))}
              </Select>
            </Field>
          )}

          <Field
            label={formCopy.message}
            htmlFor="application-message"
            hint={
              <>
                {formCopy.messageHint} · {formCopy.messageCount(runeLength(form.message))}
              </>
            }
            error={errors.message}
            className="sm:col-span-2"
          >
            <TextArea
              id="application-message"
              rows={4}
              value={form.message}
              placeholder={formCopy.messagePlaceholder}
              invalid={Boolean(errors.message)}
              disabled={mutation.isPending}
              onChange={(event) => update('message', event.target.value)}
            />
          </Field>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Button type="submit" loading={mutation.isPending} disabled={!listingReady}>
            {mutation.isPending ? formCopy.submitting : formCopy.submit}
          </Button>
        </div>
      </form>
    </Section>
  )
}
