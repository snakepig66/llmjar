/**
 * 买家控制台 · SC 余额与获取说明。
 *
 * 余额与流水笔数来自 GET /api/user/sc；SC 与钱包余额无关，获取方式为渠道
 * 评价奖励与运营调整，页面给出「我的评价」入口。
 */

import { Link } from '@tanstack/react-router'

import { copy } from '@/copy'
import { Stat } from '@/ui'
import { Section } from '@/features/console/components/DataState'
import { formatCount } from '@/features/console/format'

import { formatSC, type SCAccount } from './sc'

const page = copy.pages.consoleScShop
const balanceCopy = page.balance

export function ScBalanceSection(props: { account: SCAccount }) {
  return (
    <Section title={balanceCopy.title} hint={balanceCopy.hint}>
      <div className="grid gap-4 sm:grid-cols-2">
        <section className="glass-inset p-4">
          <Stat
            label={balanceCopy.available}
            value={formatSC(props.account.balance)}
            hint={balanceCopy.unitHint}
          />
        </section>
        <section className="glass-inset p-4">
          <Stat
            label={balanceCopy.ledgerCount}
            value={formatCount(props.account.ledger_count)}
          />
        </section>
      </div>
      <p className="mt-4 text-meta leading-5 text-ink-3">
        {balanceCopy.earnHint}
        <Link
          to="/console/reviews"
          className="font-medium text-brand underline-offset-4 hover:underline"
        >
          {balanceCopy.earnLink}
        </Link>
        {balanceCopy.earnAfter}
      </p>
    </Section>
  )
}
