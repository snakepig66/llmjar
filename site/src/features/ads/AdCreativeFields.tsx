/**
 * 广告素材表单字段：图片槽为图片地址 + 跳转链接，文字槽为文案 + 跳转链接。
 * 新建订单与修改待审核素材共用同一组字段和校验文案。
 */

import { copy } from '@/copy'
import {
  Field,
  TextInput,
} from '@/features/console/components/form'

import {
  adTextLength,
  type AdCreativeErrors,
  type AdCreativeForm,
  type AdSlotKind,
} from './ad-slots'

export interface AdCreativeFieldsProps {
  kind: AdSlotKind
  value: AdCreativeForm
  errors: AdCreativeErrors
  onChange: (next: AdCreativeForm) => void
  idPrefix: string
  disabled?: boolean
}

export function AdCreativeFields(props: AdCreativeFieldsProps) {
  const labels = copy.pages.consoleAds.order
  const imageUrlId = `${props.idPrefix}-image-url`
  const targetUrlId = `${props.idPrefix}-target-url`
  const textId = `${props.idPrefix}-text`

  function update(patch: Partial<AdCreativeForm>) {
    props.onChange({ ...props.value, ...patch })
  }

  const targetField = (
    <Field
      label={labels.targetUrl}
      htmlFor={targetUrlId}
      hint={labels.targetUrlHint}
      error={props.errors.targetUrl}
    >
      <TextInput
        id={targetUrlId}
        value={props.value.targetUrl}
        placeholder={labels.targetUrlPlaceholder}
        invalid={Boolean(props.errors.targetUrl)}
        disabled={props.disabled}
        onChange={(event) => update({ targetUrl: event.target.value })}
      />
    </Field>
  )

  if (props.kind === 'image') {
    return (
      <div className="space-y-4">
        <Field
          label={labels.imageUrl}
          htmlFor={imageUrlId}
          hint={labels.imageUrlHint}
          error={props.errors.imageUrl}
        >
          <TextInput
            id={imageUrlId}
            value={props.value.imageUrl}
            placeholder={labels.imageUrlPlaceholder}
            invalid={Boolean(props.errors.imageUrl)}
            disabled={props.disabled}
            onChange={(event) => update({ imageUrl: event.target.value })}
          />
        </Field>
        {targetField}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <Field
        label={labels.text}
        htmlFor={textId}
        hint={
          <span className="tabular-nums">
            {labels.textCount(adTextLength(props.value.text))}
          </span>
        }
        error={props.errors.text}
      >
        <TextInput
          id={textId}
          value={props.value.text}
          placeholder={labels.textPlaceholder}
          invalid={Boolean(props.errors.text)}
          disabled={props.disabled}
          onChange={(event) => update({ text: event.target.value })}
        />
      </Field>
      {targetField}
    </div>
  )
}
