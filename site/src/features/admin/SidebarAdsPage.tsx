/**
 * 运营后台 · 侧栏广告（/console/ops/sidebar-ads，root-only）。
 *
 * 后端契约见 controller/sidebar_ads.go：读取 GET /api/sidebar-ads，保存
 * PUT /api/sidebar-ads。页面提供 3 个图片槽（图片地址/跳转链接/可选到期）、
 * 3 个文字槽（≤60 字/跳转链接/可选到期）与 6 个槽位的可招租开关，并按当前
 * 表单内容实时预览公开侧栏的展示效果。提交前先做与后端一致的校验，错误按
 * 字段展示；保存失败把后端英文原因映射为中文 toast，成功后刷新配置与公开缓存。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { copy } from '@/copy'
import { PageHeader, SaveBar, Switch, useToast } from '@/ui'

import {
  SIDEBAR_ADS_IMAGE_SLOTS,
  SIDEBAR_ADS_SLOT_KEYS,
  SIDEBAR_ADS_TEXT_SLOTS,
  isSidebarAdsEmpty,
  resolveSidebarAds,
  sidebarAdsQuery,
  sidebarAdsTextLength,
  type SidebarAdsSlotKey,
} from '@/features/ads/api'
import { SidebarAdsView } from '@/features/ads/SidebarAdsView'

import {
  ErrorBlock,
  Field,
  Notice,
  PageSkeleton,
  Section,
  TextInput,
} from './components'
import { adminErrorMessage } from './errors'
import {
  adminSidebarAdsQuery,
  formFromSidebarAds,
  formToPreviewAds,
  saveSidebarAds,
  validateSidebarAdsForm,
  type SidebarAdsFieldErrors,
  type SidebarAdsFormState,
  type SidebarAdsImageForm,
  type SidebarAdsTextForm,
} from './sidebar-ads-api'

const page = copy.pages.adminSidebarAds
const form = page.form

function slotTitle(slot: SidebarAdsSlotKey): string {
  const index = Number(slot.slice(-1))
  return slot.startsWith('image_') ? page.slot.image(index) : page.slot.text(index)
}

export function SidebarAdsPage() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const ads = useQuery(adminSidebarAdsQuery())
  const adsData = ads.data

  const [formState, setFormState] = useState<SidebarAdsFormState | null>(() =>
    adsData ? formFromSidebarAds(adsData) : null,
  )
  const [baseline, setBaseline] = useState<SidebarAdsFormState | null>(() =>
    adsData ? formFromSidebarAds(adsData) : null,
  )
  const [errors, setErrors] = useState<SidebarAdsFieldErrors>({})

  // Every successful GET (initial load, retry, post-save refresh) becomes the
  // new baseline, so server normalization (trim / dropped slots) is reflected
  // in the form and the SaveBar dirty state resets.
  useEffect(() => {
    if (!adsData) return
    const next = formFromSidebarAds(adsData)
    setFormState(next)
    setBaseline(next)
    setErrors({})
  }, [adsData])

  const save = useMutation({
    mutationFn: saveSidebarAds,
    onSuccess: async () => {
      toast.show({ title: page.toast.saved, tone: 'success' })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: adminSidebarAdsQuery().queryKey }),
        queryClient.invalidateQueries({ queryKey: sidebarAdsQuery().queryKey }),
      ])
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  function clearFieldError(key: string) {
    setErrors((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  function updateImageSlot(index: number, field: keyof SidebarAdsImageForm, value: string) {
    const slotKey = SIDEBAR_ADS_IMAGE_SLOTS[index]
    setFormState((current) => {
      if (!current) return current
      return {
        ...current,
        images: current.images.map((slot, i) => (i === index ? { ...slot, [field]: value } : slot)),
      }
    })
    clearFieldError(`${slotKey}.${field}`)
  }

  function updateTextSlot(index: number, field: keyof SidebarAdsTextForm, value: string) {
    const slotKey = SIDEBAR_ADS_TEXT_SLOTS[index]
    setFormState((current) => {
      if (!current) return current
      return {
        ...current,
        texts: current.texts.map((slot, i) => (i === index ? { ...slot, [field]: value } : slot)),
      }
    })
    clearFieldError(`${slotKey}.${field}`)
  }

  function updateRentable(slot: SidebarAdsSlotKey, next: boolean) {
    setFormState((current) =>
      current ? { ...current, rentable: { ...current.rentable, [slot]: next } } : current,
    )
  }

  function handleReset() {
    if (save.isPending || !baseline) return
    setFormState(baseline)
    setErrors({})
  }

  function handleSave() {
    if (save.isPending || !formState) return
    const result = validateSidebarAdsForm(formState)
    if (!result.payload) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    save.mutate(result.payload)
  }

  const dirty =
    formState !== null &&
    baseline !== null &&
    JSON.stringify(formState) !== JSON.stringify(baseline)
  const previewAds = formState ? formToPreviewAds(formState) : null
  const previewResolved = previewAds ? resolveSidebarAds(previewAds) : null
  const previewHasContent = Boolean(
    previewResolved && (previewResolved.images.length > 0 || previewResolved.texts.length > 0),
  )
  const savedIsEmpty = adsData ? isSidebarAdsEmpty(adsData) : false
  const waitingForForm = !ads.isError && (!formState || !baseline)

  return (
    <>
      <PageHeader title={page.title} lead={page.lead} />

      <div className="mt-6">
        {ads.isPending || waitingForForm ? (
          <PageSkeleton rows={5} />
        ) : ads.isError ? (
          <ErrorBlock error={ads.error} onRetry={() => void ads.refetch()} />
        ) : formState && baseline ? (
          <>
            {savedIsEmpty ? (
              <Notice tone="neutral" title={page.emptyTitle} className="mb-6">
                <p>{page.emptyReason}</p>
                <p className="mt-1">{page.emptyNext}</p>
              </Notice>
            ) : null}

            <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_260px]">
              <div className="min-w-0 space-y-6">
                <Section title={page.sections.images} hint={page.sections.imagesHint}>
                  <div className="space-y-4">
                    {formState.images.map((slot, index) => {
                      const slotKey = SIDEBAR_ADS_IMAGE_SLOTS[index]
                      const title = page.slot.image(index + 1)
                      const imageError = errors[`${slotKey}.image`]
                      const urlError = errors[`${slotKey}.url`]
                      const expiresError = errors[`${slotKey}.expiresAt`]
                      return (
                        <fieldset
                          key={slotKey}
                          className="min-w-0 rounded-lg border border-line bg-surface/60 p-4"
                        >
                          <legend className="px-1 text-meta font-medium text-ink">{title}</legend>
                          <div className="mt-1 grid gap-4 sm:grid-cols-2">
                            <Field
                              label={form.image}
                              htmlFor={`sidebar-ad-${slotKey}-image`}
                              error={imageError}
                              hint={form.imageHint}
                            >
                              <TextInput
                                id={`sidebar-ad-${slotKey}-image`}
                                value={slot.image}
                                placeholder={form.imagePlaceholder}
                                invalid={Boolean(imageError)}
                                onChange={(event) =>
                                  updateImageSlot(index, 'image', event.target.value)
                                }
                              />
                            </Field>
                            <Field
                              label={form.url}
                              htmlFor={`sidebar-ad-${slotKey}-url`}
                              error={urlError}
                              hint={form.urlHint}
                            >
                              <TextInput
                                id={`sidebar-ad-${slotKey}-url`}
                                value={slot.url}
                                placeholder={form.urlPlaceholder}
                                invalid={Boolean(urlError)}
                                onChange={(event) =>
                                  updateImageSlot(index, 'url', event.target.value)
                                }
                              />
                            </Field>
                            <Field
                              label={form.expiresAt}
                              htmlFor={`sidebar-ad-${slotKey}-expires`}
                              error={expiresError}
                              hint={form.expiresAtHint}
                              className="sm:col-span-2"
                            >
                              <TextInput
                                id={`sidebar-ad-${slotKey}-expires`}
                                type="datetime-local"
                                step={1}
                                value={slot.expiresAt}
                                invalid={Boolean(expiresError)}
                                onChange={(event) =>
                                  updateImageSlot(index, 'expiresAt', event.target.value)
                                }
                              />
                            </Field>
                          </div>
                        </fieldset>
                      )
                    })}
                  </div>
                </Section>

                <Section title={page.sections.texts} hint={page.sections.textsHint}>
                  <div className="space-y-4">
                    {formState.texts.map((slot, index) => {
                      const slotKey = SIDEBAR_ADS_TEXT_SLOTS[index]
                      const title = page.slot.text(index + 1)
                      const textError = errors[`${slotKey}.text`]
                      const urlError = errors[`${slotKey}.url`]
                      const expiresError = errors[`${slotKey}.expiresAt`]
                      return (
                        <fieldset
                          key={slotKey}
                          className="min-w-0 rounded-lg border border-line bg-surface/60 p-4"
                        >
                          <legend className="px-1 text-meta font-medium text-ink">{title}</legend>
                          <div className="mt-1 grid gap-4 sm:grid-cols-2">
                            <Field
                              label={form.text}
                              htmlFor={`sidebar-ad-${slotKey}-text`}
                              error={textError}
                              hint={
                                <span className="tabular-nums">
                                  {form.textCount(sidebarAdsTextLength(slot.text))}
                                </span>
                              }
                              className="sm:col-span-2"
                            >
                              <TextInput
                                id={`sidebar-ad-${slotKey}-text`}
                                value={slot.text}
                                placeholder={form.textPlaceholder}
                                invalid={Boolean(textError)}
                                onChange={(event) =>
                                  updateTextSlot(index, 'text', event.target.value)
                                }
                              />
                            </Field>
                            <Field
                              label={form.url}
                              htmlFor={`sidebar-ad-${slotKey}-url`}
                              error={urlError}
                              hint={form.urlHint}
                            >
                              <TextInput
                                id={`sidebar-ad-${slotKey}-url`}
                                value={slot.url}
                                placeholder={form.urlPlaceholder}
                                invalid={Boolean(urlError)}
                                onChange={(event) =>
                                  updateTextSlot(index, 'url', event.target.value)
                                }
                              />
                            </Field>
                            <Field
                              label={form.expiresAt}
                              htmlFor={`sidebar-ad-${slotKey}-expires`}
                              error={expiresError}
                              hint={form.expiresAtHint}
                            >
                              <TextInput
                                id={`sidebar-ad-${slotKey}-expires`}
                                type="datetime-local"
                                step={1}
                                value={slot.expiresAt}
                                invalid={Boolean(expiresError)}
                                onChange={(event) =>
                                  updateTextSlot(index, 'expiresAt', event.target.value)
                                }
                              />
                            </Field>
                          </div>
                        </fieldset>
                      )
                    })}
                  </div>
                </Section>

                <Section title={page.sections.rentable} hint={page.sections.rentableHint}>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {SIDEBAR_ADS_SLOT_KEYS.map((slot) => (
                      <Switch
                        key={slot}
                        checked={formState.rentable[slot]}
                        onCheckedChange={(next) => updateRentable(slot, next)}
                        label={form.rentableLabel(slotTitle(slot))}
                      />
                    ))}
                  </div>
                </Section>

                <SaveBar
                  dirty={dirty}
                  saving={save.isPending}
                  onSave={handleSave}
                  onCancel={handleReset}
                  saveLabel={page.actions.save}
                  savingLabel={copy.common.saving}
                  cancelLabel={page.actions.reset}
                  className="rounded-xl"
                />
              </div>

              <Section
                title={page.sections.preview}
                hint={page.sections.previewHint}
                className="min-w-0 self-start xl:sticky xl:top-4"
              >
                {previewAds && previewHasContent ? (
                  <SidebarAdsView ads={previewAds} nowMs={Date.now()} />
                ) : (
                  <p className="text-meta leading-5 text-ink-3">{page.sections.previewEmpty}</p>
                )}
              </Section>
            </div>
          </>
        ) : null}
      </div>
    </>
  )
}
