import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'
import { Button, Tag, useToast } from '@/ui'

import { keyDetailQuery, saveKeyPref } from '@/features/console/api'
import type { KeyPref } from '@/features/console/types'

const text = copy.pages.records.detail.route
const shared = copy.pages.consoleShared

export interface SellerRouteActionsProps {
  tokenId: number
  sellerId: number
}

/**
 * Buyer shortcut inside the request detail drawer: prefer or block the seller
 * that served this request on the key that made it. Writing either list drops
 * the seller from the other one, mirroring the mutually-exclusive routing
 * rules enforced by the key editing form. Rendered only when the key still
 * exists; a key with 「只用某一家」 set makes both lists no-ops, so the
 * controls disable with an explanation instead of silently doing nothing.
 */
export function SellerRouteActions({ tokenId, sellerId }: SellerRouteActionsProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const detail = useQuery(keyDetailQuery(tokenId))
  const [busy, setBusy] = useState<'prefer' | 'block' | null>(null)

  if (detail.isPending || detail.isError || !detail.data) return null

  const pref = detail.data.pref
  const preferIds = pref?.prefer_seller_ids ?? []
  const blockIds = pref?.block_seller_ids ?? []
  const onlyLocked = (pref?.only_seller_id ?? 0) > 0
  const isPreferred = preferIds.includes(sellerId)
  const isBlocked = blockIds.includes(sellerId)

  async function apply(action: 'prefer' | 'block', undo: boolean) {
    const nextPrefer = new Set(preferIds)
    const nextBlock = new Set(blockIds)
    if (action === 'prefer') {
      if (undo) nextPrefer.delete(sellerId)
      else {
        nextPrefer.add(sellerId)
        nextBlock.delete(sellerId)
      }
    } else {
      if (undo) nextBlock.delete(sellerId)
      else {
        nextBlock.add(sellerId)
        nextPrefer.delete(sellerId)
      }
    }
    const base: Omit<KeyPref, 'models'> = pref ?? {
      token_id: tokenId,
      strategy: 'balanced',
      model_scope: 'all',
      price_cap_milli: 0,
      prefer_seller_ids: [],
      block_seller_ids: [],
      only_seller_id: 0,
      allow_fallback: false,
      rpm: 0,
      official_only: false,
    }

    setBusy(action)
    try {
      await saveKeyPref({
        token_id: tokenId,
        strategy: base.strategy,
        model_scope: base.model_scope,
        price_cap_milli: base.price_cap_milli,
        prefer_seller_ids: [...nextPrefer].sort((a, b) => a - b),
        block_seller_ids: [...nextBlock].sort((a, b) => a - b),
        only_seller_id: base.only_seller_id,
        allow_fallback: base.allow_fallback,
        rpm: base.rpm,
        official_only: base.official_only,
      })
      toast.show({
        title: undo ? text.undoSaved : action === 'prefer' ? text.preferSaved : text.blockSaved,
        tone: 'success',
      })
      await queryClient.invalidateQueries({ queryKey: ['console', 'key', tokenId] })
      await queryClient.invalidateQueries({ queryKey: ['console', 'keys'] })
    } catch (error) {
      toast.show({
        title: error instanceof ApiError ? error.message : shared.errorHint,
        tone: 'error',
      })
    } finally {
      setBusy(null)
    }
  }

  if (onlyLocked) {
    return <p className="text-caption text-ink-3">{text.onlyHint}</p>
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {isPreferred ? <Tag tone="brand">{text.preferredTag}</Tag> : null}
      {isBlocked ? <Tag tone="warning">{text.blockedTag}</Tag> : null}
      <Button
        size="sm"
        variant="secondary"
        disabled={busy !== null}
        loading={busy === 'prefer'}
        onClick={() => void apply('prefer', isPreferred)}
      >
        {busy === 'prefer' ? text.saving : isPreferred ? text.preferUndo : text.prefer}
      </Button>
      <Button
        size="sm"
        variant="secondary"
        disabled={busy !== null}
        loading={busy === 'block'}
        onClick={() => void apply('block', isBlocked)}
        className={isBlocked ? '' : 'text-danger hover:border-danger hover:text-danger'}
      >
        {busy === 'block' ? text.saving : isBlocked ? text.blockUndo : text.block}
      </Button>
    </div>
  )
}
