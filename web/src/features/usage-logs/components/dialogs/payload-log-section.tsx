import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { api } from '@/lib/api'

import type { UsageLog } from '../../data/schema'
import { DetailSection } from './log-detail-layout'

type PayloadLog = {
  request_body?: string
  response_body?: string
  request_truncated?: boolean
  response_truncated?: boolean
}

export function PayloadLogSection(props: {
  log: UsageLog
  open: boolean
}) {
  const { t } = useTranslation()
  const requestId = props.log.request_id || ''
  const query = useQuery({
    queryKey: ['usage-log-payload', requestId],
    enabled: props.open && Boolean(requestId),
    retry: false,
    queryFn: async () => {
      const res = await api.get('/api/log/payload', {
        params: { request_id: requestId },
      })
      return res.data?.data as PayloadLog | undefined
    },
  })

  if (!requestId || !query.data) return null

  return (
    <DetailSection label={t('Plaintext Log')}>
      <div className='space-y-3'>
        <div>
          <div className='text-muted-foreground mb-1 text-xs font-medium'>
            {t('Request Body')}
            {query.data.request_truncated ? ` (${t('Truncated')})` : ''}
          </div>
          <pre className='bg-background/80 max-h-64 overflow-auto rounded border p-2 font-mono text-xs break-all whitespace-pre-wrap'>
            {query.data.request_body || t('No content')}
          </pre>
        </div>
        <div>
          <div className='text-muted-foreground mb-1 text-xs font-medium'>
            {t('Response Body')}
            {query.data.response_truncated ? ` (${t('Truncated')})` : ''}
          </div>
          <pre className='bg-background/80 max-h-64 overflow-auto rounded border p-2 font-mono text-xs break-all whitespace-pre-wrap'>
            {query.data.response_body || t('No content')}
          </pre>
        </div>
      </div>
    </DetailSection>
  )
}
