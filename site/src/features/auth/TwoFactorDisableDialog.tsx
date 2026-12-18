import { useState } from 'react'

import { copy } from '@/copy'
import { Field, Notice } from '@/features/console/components/form'
import { Button, Dialog, Input } from '@/ui'

import {
  disableTwoFA,
  requestTwoFACodeProof,
  TWOFA_DISABLE_SCOPE,
  twofaErrorMessage,
} from './twofa'

const page = copy.pages.consoleAccount.twofa
const shared = copy.pages.consoleShared

export interface TwoFactorDisableDialogProps {
  onClose: () => void
  onDisabled: () => void
}

/**
 * Disabling 2FA needs a one-use `2fa.disable` proof verified with an
 * authenticator code or an unused backup code. The backend rotates the login
 * session on success, which disableTwoFA applies.
 */
export function TwoFactorDisableDialog(props: TwoFactorDisableDialogProps) {
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  async function submit() {
    if (submitting) return
    const trimmed = code.trim()
    if (!trimmed) {
      setError(page.disableCodeRequired)
      return
    }
    setError('')
    setSubmitting(true)
    try {
      const proof = await requestTwoFACodeProof(TWOFA_DISABLE_SCOPE, trimmed)
      await disableTwoFA(proof)
      props.onDisabled()
    } catch (caught) {
      setError(twofaErrorMessage(caught, page.failed, 'code'))
      setSubmitting(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !submitting) props.onClose()
      }}
      title={page.disableTitle}
      description={page.disableLead}
      footer={
        <>
          <Button variant="secondary" disabled={submitting} onClick={props.onClose}>
            {shared.cancel}
          </Button>
          <Button
            type="submit"
            form="twofa-disable-form"
            variant="danger"
            loading={submitting}
          >
            {submitting ? page.disabling : page.disableConfirm}
          </Button>
        </>
      }
    >
      <form
        id="twofa-disable-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <Notice tone="warning" className="mb-4">
          {page.disableWarning}
        </Notice>
        <Field
          label={page.disableCodeLabel}
          htmlFor="twofa-disable-code"
          hint={page.disableCodeHint}
        >
          <Input
            id="twofa-disable-code"
            autoComplete="one-time-code"
            autoFocus
            maxLength={9}
            placeholder={page.disableCodePlaceholder}
            invalid={Boolean(error)}
            disabled={submitting}
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
        </Field>
        {error ? (
          <p role="alert" className="mt-3 text-meta leading-5 text-danger">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  )
}
