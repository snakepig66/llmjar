/**
 * 兑换码生成结果弹窗。
 *
 * 新生成的完整 key 只在父页面的组件 state 与这个弹窗里存在；关闭弹窗即丢弃，
 * 不写入日志、URL、localStorage、sessionStorage 或 React Query 缓存。弹窗提供
 * 单条复制与复制全部；若生成中途失败，会保留后端已写入的 key 并提示部分失败。
 */

import { copy } from '@/copy'
import { Button, CopyButton, Dialog } from '@/ui'

import { Notice } from './components'
import type { RedemptionGenerationResult } from './RedemptionDrawer'
import { formatQuotaYuan } from './redemptions-api'

const page = copy.pages.adminRedemptions
const generatedCopy = page.generated

export interface RedemptionKeysDialogProps {
  /** null 时弹窗关闭；非 null 时展示本次生成的 key。 */
  result: RedemptionGenerationResult | null
  perUnit: number
  onClose: () => void
}

export function RedemptionKeysDialog(props: RedemptionKeysDialogProps) {
  const result = props.result
  if (!result) return null
  const count = result.keys.length

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={result.partial ? generatedCopy.partialTitle(count) : generatedCopy.title(count)}
      description={generatedCopy.hint}
      footer={
        <>
          <CopyButton
            text={result.keys.join('\n')}
            label={generatedCopy.copyAll}
            toast={copy.common.copied}
          />
          <Button onClick={props.onClose}>{generatedCopy.close}</Button>
        </>
      }
    >
      <div className="space-y-4">
        {result.partial ? (
          <Notice tone="warning" title={generatedCopy.partialNotice}>
            {generatedCopy.partialHint}
          </Notice>
        ) : null}
        <p className="text-meta leading-5 text-ink-3">
          {generatedCopy.meta(result.name, formatQuotaYuan(result.quota, props.perUnit))}
        </p>
        <ul className="space-y-2">
          {result.keys.map((key, index) => (
            <li
              key={`${index}-${key}`}
              className="flex items-center gap-2 rounded-md border border-line bg-bg-soft/70 px-3 py-2"
            >
              <span className="w-6 shrink-0 text-caption tabular-nums text-ink-3">
                {index + 1}
              </span>
              <code className="min-w-0 flex-1 break-all font-mono text-meta leading-5 text-ink">
                {key}
              </code>
              <CopyButton
                variant="icon"
                text={key}
                label={generatedCopy.copyOneLabel(index + 1)}
              />
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  )
}
