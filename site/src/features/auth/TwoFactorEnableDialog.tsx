import { useState } from 'react'

import { copy } from '@/copy'
import { Field } from '@/features/console/components/form'
import { ApiError } from '@/lib/api'
import { Button, CopyButton, Dialog, Input, PasswordInput } from '@/ui'

import { TwoFactorQrCode } from './TwoFactorQr'
import {
  enableTwoFA,
  requestTwoFASetupProof,
  startTwoFASetup,
  twofaErrorMessage,
  type TwoFASetupData,
} from './twofa'

const page = copy.pages.consoleAccount.twofa
const shared = copy.pages.consoleShared

export interface TwoFactorEnableDialogProps {
  onClose: () => void
  onEnabled: () => void
}

/**
 * Enrollment flow: verify the current password for a `2fa.setup` proof, then
 * show the QR code, secret and backup codes and confirm with a 6-digit code.
 * The secret and backup codes stay in this component's state and are dropped
 * when the dialog unmounts.
 */
export function TwoFactorEnableDialog(props: TwoFactorEnableDialogProps) {
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [setup, setSetup] = useState<TwoFASetupData | null>(null)
  const [code, setCode] = useState('')
  const [enabling, setEnabling] = useState(false)
  const [error, setError] = useState('')
  const [expired, setExpired] = useState(false)

  const busy = submitting || enabling

  function close() {
    if (busy) return
    props.onClose()
  }

  async function verifyPassword() {
    if (submitting) return
    if (!password.trim()) {
      setError(page.passwordRequired)
      return
    }
    setError('')
    setExpired(false)
    setSubmitting(true)
    try {
      const proof = await requestTwoFASetupProof(password)
      const data = await startTwoFASetup(proof)
      setPassword('')
      setSetup(data)
      setCode('')
    } catch (caught) {
      setError(twofaErrorMessage(caught, page.failed, 'password'))
    } finally {
      setSubmitting(false)
    }
  }

  async function confirmEnable() {
    if (!setup || enabling) return
    const trimmed = code.trim()
    if (!/^\d{6}$/.test(trimmed)) {
      setError(page.codeInvalid)
      return
    }
    setError('')
    setExpired(false)
    setEnabling(true)
    try {
      await enableTwoFA(trimmed, setup.flow_token)
      props.onEnabled()
    } catch (caught) {
      setError(twofaErrorMessage(caught, page.failed, 'code'))
      if (caught instanceof ApiError && caught.code === 'TWOFA_SETUP_INVALID') {
        setExpired(true)
      }
      setEnabling(false)
    }
  }

  function restart() {
    if (busy) return
    setSetup(null)
    setCode('')
    setPassword('')
    setError('')
    setExpired(false)
  }

  if (!setup) {
    return (
      <Dialog
        open
        onOpenChange={(next) => {
          if (!next) close()
        }}
        title={page.enableTitle}
        description={page.enableLead}
        footer={
          <>
            <Button variant="secondary" disabled={submitting} onClick={close}>
              {shared.cancel}
            </Button>
            <Button
              type="submit"
              form="twofa-password-form"
              loading={submitting}
            >
              {submitting ? page.verifying : page.verify}
            </Button>
          </>
        }
      >
        <form
          id="twofa-password-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            void verifyPassword()
          }}
        >
          <Field label={page.password} htmlFor="twofa-current-password">
            <PasswordInput
              id="twofa-current-password"
              autoComplete="current-password"
              autoFocus
              placeholder={page.passwordPlaceholder}
              invalid={Boolean(error)}
              disabled={submitting}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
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

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close()
      }}
      title={page.setupTitle}
      description={page.setupLead}
      footer={
        <>
          {expired ? (
            <Button variant="secondary" disabled={enabling} onClick={restart}>
              {page.restart}
            </Button>
          ) : null}
          <Button variant="secondary" disabled={enabling} onClick={close}>
            {shared.cancel}
          </Button>
          <Button type="submit" form="twofa-enable-form" loading={enabling}>
            {enabling ? page.enabling : page.enableConfirm}
          </Button>
        </>
      }
    >
      <form
        id="twofa-enable-form"
        noValidate
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          void confirmEnable()
        }}
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <div className="flex shrink-0 justify-center rounded-lg border border-line bg-white p-3">
            <TwoFactorQrCode value={setup.qr_code_data} label={page.qrLabel} />
          </div>
          <div className="min-w-0 flex-1 space-y-3">
            <p className="text-meta leading-5 text-ink-3">{page.qrHint}</p>

            <div>
              <p className="text-meta font-medium text-ink-2">{page.secretLabel}</p>
              <div className="mt-1 flex items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded-md border border-line bg-bg-soft px-3 py-2 font-mono text-meta text-ink">
                  {setup.secret}
                </code>
                <CopyButton text={setup.secret} label={page.secretCopy} variant="icon" />
              </div>
            </div>

            <div>
              <p className="text-meta font-medium text-ink-2">{page.backupTitle}</p>
              <p className="mt-0.5 text-caption leading-5 text-ink-3">{page.backupHint}</p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {setup.backup_codes.map((item) => (
                  <span
                    key={item}
                    className="rounded-md border border-line bg-bg-soft px-2 py-1.5 text-center font-mono text-meta text-ink"
                  >
                    {item}
                  </span>
                ))}
              </div>
              {setup.backup_codes.length > 0 ? (
                <CopyButton
                  className="mt-2"
                  text={setup.backup_codes.join('\n')}
                  label={page.backupCopyAll}
                />
              ) : null}
            </div>
          </div>
        </div>

        <Field label={page.codeLabel} htmlFor="twofa-enable-code" hint={page.codeHint}>
          <Input
            id="twofa-enable-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder={page.codePlaceholder}
            invalid={Boolean(error)}
            disabled={enabling}
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
        </Field>

        {error ? (
          <p role="alert" className="text-meta leading-5 text-danger">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  )
}
