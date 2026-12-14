import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'

import { copy } from '@/copy'
import { writeClipboard } from '@/lib/clipboard'
import { plazaModelsQuery, squareModelsQuery } from '@/features/market/api'
import { currentBaseUrl } from '@/features/market/url'
import { Button, useToast } from '@/ui'

const page = copy.pages.consoleKeys
const dialogCopy = page.createDialog
const shared = copy.pages.consoleShared

export interface ClientConnectPanelProps {
  keyType: 'standard' | 'shared'
  /** Shared keys only: whether the key is scoped to hand-picked models. */
  modelScope?: 'all' | 'selected' | null
  /** Models attached to the key when modelScope is 'selected'. */
  keyModels?: string[]
  /** The plaintext key embedded into every config snippet. */
  tokenKey: string
}

/**
 * One-click client onboarding panel: pick a recommended model and copy a
 * ready-to-paste config for Claude Code, Codex, OpenAI SDK, Cursor or Cherry
 * Studio. Shared by the post-creation success screen and the key card's
 * 一键接入 dialog so both surfaces offer the exact same snippets.
 */
export function ClientConnectPanel({
  keyType,
  modelScope,
  keyModels,
  tokenKey,
}: ClientConnectPanelProps) {
  const toast = useToast()
  const [copiedConfig, setCopiedConfig] = useState<string | null>(null)
  const squareQuery = useQuery(squareModelsQuery())
  const plazaQuery = useQuery(plazaModelsQuery())
  const marketModels = squareQuery.data ?? []
  const plazaModels = plazaQuery.data ?? []

  const availableModels = useMemo(() => {
    const fallback = ['claude-3-5-sonnet', 'claude-3-7-sonnet', 'deepseek-chat', 'gpt-4o']
    if (keyType === 'standard') {
      return plazaModels.length > 0 ? plazaModels.map((m) => m.model) : fallback
    }
    if (modelScope === 'selected' && keyModels && keyModels.length > 0) {
      return keyModels
    }
    return marketModels.length > 0 ? marketModels.map((m) => m.model) : fallback
  }, [keyType, modelScope, keyModels, plazaModels, marketModels])

  const recommendedModel = useMemo(() => {
    const claudeMatch = availableModels.find(
      (m) => m.includes('claude-3-5-sonnet') || m.includes('claude'),
    )
    return claudeMatch || availableModels[0] || 'claude-3-5-sonnet'
  }, [availableModels])

  const [activeModel, setActiveModel] = useState<string>(recommendedModel)

  useEffect(() => {
    if (recommendedModel && (!activeModel || !availableModels.includes(activeModel))) {
      setActiveModel(recommendedModel)
    }
  }, [recommendedModel, availableModels, activeModel])

  const baseUrl = `${currentBaseUrl()}/v1`
  // The Anthropic SDK appends /v1/messages itself, so Claude Code's base URL
  // must be the origin rather than the OpenAI-style /v1 base.
  const claudeBaseUrl = currentBaseUrl()
  const configs = [
    {
      key: 'claudeCode',
      label: dialogCopy.claudeCode,
      text: claudeCodeConfig(claudeBaseUrl, tokenKey, activeModel),
    },
    {
      key: 'codex',
      label: dialogCopy.codex,
      text: codexConfig(baseUrl, tokenKey, activeModel),
    },
    {
      key: 'openaiSdk',
      label: dialogCopy.openaiSdk,
      text: openAISDKConfig(baseUrl, tokenKey),
    },
    {
      key: 'cursor',
      label: dialogCopy.cursor,
      text: openAIConfig(baseUrl, tokenKey, activeModel),
    },
    {
      key: 'cherryStudio',
      label: dialogCopy.cherryStudio,
      text: cherryStudioConfig(baseUrl, tokenKey, activeModel),
    },
  ]

  async function copyConfig(key: string, text: string) {
    const ok = await writeClipboard(text)
    setCopiedConfig(ok ? key : null)
    toast.show({
      title: ok ? shared.copied : shared.copyFailed,
      tone: ok ? 'success' : 'error',
    })
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-body font-medium text-ink">{dialogCopy.configsTitle}</div>
          <p className="mt-0.5 text-meta text-ink-3">{dialogCopy.configsHint}</p>
        </div>
        <div className="flex items-center gap-1.5 text-meta">
          <label htmlFor="config-model-select" className="text-ink-3">
            推荐模型：
          </label>
          <select
            id="config-model-select"
            value={activeModel}
            onChange={(e) => setActiveModel(e.target.value)}
            className="rounded border border-line bg-surface/70 px-2 py-1 font-mono text-meta text-ink focus:border-brand/60 focus:outline-none"
          >
            {availableModels.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="mt-2 space-y-2">
        {configs.map((config) => (
          <div key={config.key} className="glass-inset">
            <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
              <span className="text-meta font-medium text-ink">{config.label}</span>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void copyConfig(config.key, config.text)}
              >
                {copiedConfig === config.key ? shared.copied : dialogCopy.copyConfig}
              </Button>
            </div>
            <pre className="overflow-x-auto px-3 py-2 font-mono text-caption leading-5 text-ink">
              {config.text}
            </pre>
            {config.key === 'claudeCode' ? (
              <p className="border-t border-line/60 px-3 py-1.5 text-caption text-ink-3">
                填根地址，不要加 /v1
              </p>
            ) : null}
            {config.key === 'codex' ? (
              <p className="border-t border-line/60 px-3 py-1.5 text-caption text-ink-3">
                写入 ~/.codex/config.toml，再 export 环境变量
              </p>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  )
}

function claudeCodeConfig(baseUrl: string, key: string, model: string): string {
  return [
    `export ANTHROPIC_BASE_URL="${baseUrl}"`,
    `export ANTHROPIC_AUTH_TOKEN="${key}"`,
    `export ANTHROPIC_MODEL="${model}"`,
  ].join('\n')
}

function codexConfig(baseUrl: string, key: string, model: string): string {
  return [
    '# ~/.codex/config.toml',
    `model = "${model}"`,
    'model_provider = "llmjar"',
    '',
    '[model_providers.llmjar]',
    'name = "LLM Jar"',
    `base_url = "${baseUrl}"`,
    'env_key = "LLMJAR_API_KEY"',
    'wire_api = "chat"',
    '',
    '# 终端环境变量',
    `export LLMJAR_API_KEY="${key}"`,
  ].join('\n')
}

function openAISDKConfig(baseUrl: string, key: string): string {
  return [`export OPENAI_BASE_URL="${baseUrl}"`, `export OPENAI_API_KEY="${key}"`].join('\n')
}

function openAIConfig(baseUrl: string, key: string, model: string): string {
  return [`Base URL: ${baseUrl}`, `API Key: ${key}`, `Model: ${model}`].join('\n')
}

function cherryStudioConfig(baseUrl: string, key: string, model: string): string {
  return [`API 地址: ${baseUrl}`, `API Key: ${key}`, `模型: ${model}`].join('\n')
}
