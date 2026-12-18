import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'

import { copy } from '@/copy'
import { ErrorBlock, Section, Skeleton } from '@/features/console/components/DataState'
import { Notice } from '@/features/console/components/form'
import { Button, Tag, useToast } from '@/ui'

import { TwoFactorBackupDialog } from './TwoFactorBackupDialog'
import { TwoFactorDisableDialog } from './TwoFactorDisableDialog'
import { TwoFactorEnableDialog } from './TwoFactorEnableDialog'
import { fetchTwoFAStatus } from './twofa'

const page = copy.pages.consoleAccount.twofa

type ActiveDialog = 'enable' | 'disable' | 'backup' | null

/**
 * Account-page 2FA card. Status comes from GET /user/2fa/status; enrollment,
 * disabling and backup-code regeneration run in dialogs that keep secrets in
 * local component state only (they unmount when closed).
 */
export function TwoFactorCard() {
  const toast = useToast()
  const [dialog, setDialog] = useState<ActiveDialog>(null)
  const status = useQuery({
    queryKey: ['account', 'twofa', 'status'],
    queryFn: fetchTwoFAStatus,
    staleTime: 30_000,
  })

  function closeDialog() {
    setDialog(null)
  }

  function handleEnabled() {
    setDialog(null)
    toast.show({ title: page.enabledSuccess, tone: 'success' })
    void status.refetch()
  }

  function handleDisabled() {
    setDialog(null)
    toast.show({ title: page.disabledSuccess, tone: 'success' })
    void status.refetch()
  }

  function handleRegenerated() {
    toast.show({ title: page.regenerated, tone: 'success' })
    void status.refetch()
  }

  let content: ReactNode
  if (status.isPending) {
    content = (
      <div
        role="status"
        aria-label={copy.pages.consoleShared.loading}
        className="space-y-2"
      >
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-5 w-64" />
      </div>
    )
  } else if (status.isError) {
    content = <ErrorBlock error={status.error} onRetry={() => void status.refetch()} />
  } else {
    content = (
      <>
        <div className="flex flex-wrap items-center gap-2">
          <Tag tone={status.data.enabled ? 'success' : 'neutral'} dot>
            {status.data.enabled ? page.status.enabled : page.status.disabled}
          </Tag>
          {status.data.locked ? (
            <Tag tone="danger" dot>
              {page.status.locked}
            </Tag>
          ) : null}
          {status.data.enabled &&
          typeof status.data.backup_codes_remaining === 'number' ? (
            <span className="text-meta text-ink-3">
              {page.backupRemaining(status.data.backup_codes_remaining)}
            </span>
          ) : null}
        </div>

        <p className="mt-3 text-meta leading-6 text-ink-3">
          {status.data.enabled ? page.enabledHint : page.disabledHint}
        </p>

        {status.data.locked ? (
          <Notice tone="warning" className="mt-3">
            {page.lockedHint}
          </Notice>
        ) : null}

        <div className="mt-4 flex flex-wrap gap-2">
          {status.data.enabled ? (
            <>
              <Button
                variant="secondary"
                disabled={status.data.locked}
                onClick={() => setDialog('backup')}
              >
                {page.backupRegenerate}
              </Button>
              <Button
                variant="danger"
                disabled={status.data.locked}
                onClick={() => setDialog('disable')}
              >
                {page.disable}
              </Button>
            </>
          ) : (
            <Button onClick={() => setDialog('enable')}>{page.enable}</Button>
          )}
        </div>
      </>
    )
  }

  return (
    <Section className="mt-6" title={page.title} hint={page.lead}>
      {content}

      {dialog === 'enable' ? (
        <TwoFactorEnableDialog onClose={closeDialog} onEnabled={handleEnabled} />
      ) : null}
      {dialog === 'disable' ? (
        <TwoFactorDisableDialog onClose={closeDialog} onDisabled={handleDisabled} />
      ) : null}
      {dialog === 'backup' ? (
        <TwoFactorBackupDialog onClose={closeDialog} onRegenerated={handleRegenerated} />
      ) : null}
    </Section>
  )
}
