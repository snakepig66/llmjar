import { useState } from 'react'

import { copy } from '@/copy'
import { Field, Notice } from '@/features/console/components/form'
import { Button, CopyButton, Dialog, Input } from '@/ui'

import {
  regenerateBackupCodes,
  requestTwoFACodeProof,
  TWOFA_BACKUP_CODES_SCOPE,
  twofaErrorMessage,
} from './twofa'

const page = copy.pages.consoleAccount.twofa
const shared = copy.pages.consoleShared

export interface TwoFactorBackupDialogProps {
  onClose: () => void
  onRegenerated: () => void
}

/**
 * Regenerating backup codes invalidates every old code and advances the auth
 * version. The `2fa.backup_codes.regenerate` proof only accepts a numeric
 * authenticator code. New codes are shown once in this dialog.
 */
export function TwoFactorBackupDialog(props: TwoFactorBackupDialogProps) {
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [codes, setCodes] = useState<string[] | null>(null)

  async function submit() {
    if (submitting) return
    const trimmed = code.trim()
    if (!trimmed) {
      setError(page.backupCodeRequired)
      return
    }
    if (!/^\d{6}$/.test(trimmed)) {
      setError(page.codeInvalid)
      return
    }
    setError('')
    setSubmitting(true)
    try {
      const proof = await requestTwoFACodeProof(TWOFA_BACKUP_CODES_SCOPE, trimmed)
      const nextCodes = await regenerateBackupCodes(proof)
      setCodes(nextCodes)
      setCode('')
      props.onRegenerated()
    } catch (caught) {
      setError(twofaErrorMessage(caught, page.failed, 'code'))
    } finally {
      setSubmitting(false)
    }
  }

  if (codes) {
    return (
      <Dialog
        open
        onOpenChange={(next) => {
          if (!next) props.onClose()
        }}
        title={page.backupCodesTitle}
        description={page.backupCodesLead}
        footer={<Button onClick={props.onClose}>{page.backupCodesDone}</Button>}
      >
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 rounded-lg border border-line p-3">
            {codes.map((item) => (
              <span
                key={item}
                className="rounded-md border border-line bg-bg-soft px-2 py-1.5 text-center font-mono text-meta text-ink"
              >
                {item}
              </span>
            ))}
          </div>
          <CopyButton
            className="w-full"
            text={codes.join('\n')}
            label={page.backupCopyAll}
          />
        </div>
      </Dialog>
    )
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !submitting) props.onClose()
      }}
      title={page.backupRegenerateTitle}
      description={page.backupRegenerateLead}
      footer={
        <>
          <Button variant="secondary" disabled={submitting} onClick={props.onClose}>
            {shared.cancel}
          </Button>
          <Button
            type="submit"
            form="twofa-backup-form"
            loading={submitting}
          >
            {submitting ? page.regenerating : page.backupRegenerateConfirm}
          </Button>
        </>
      }
    >
      <form
        id="twofa-backup-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <Notice tone="warning" className="mb-4">
          {page.backupRegenerateWarning}
        </Notice>
        <Field
          label={page.backupCodeLabel}
          htmlFor="twofa-backup-code"
          hint={page.codeHint}
        >
          <Input
            id="twofa-backup-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            maxLength={6}
            placeholder={page.backupCodePlaceholder}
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
