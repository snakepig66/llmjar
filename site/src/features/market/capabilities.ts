/**
 * Capability tags for the model square.
 *
 * The square, model detail and plaza APIs publish canonical capability tags
 * from the model pool (mp_models.capabilities). Those tags are authoritative:
 * when a payload carries any recognised tag it wins over the name heuristics.
 * The heuristics remain only as a fallback for older payloads without a
 * capabilities array, or pool rows whose tags are still empty.
 */

import { copy } from '@/copy'

export const CAPABILITY_KEYS = [
  'text',
  'reasoning',
  'vision',
  'video',
  'audio',
  'tools',
  'search',
  'image',
  'embedding',
  'rerank',
  'cache',
] as const

export type CapabilityKey = (typeof CAPABILITY_KEYS)[number]

interface CapabilityRule {
  key: CapabilityKey
  test: RegExp
}

const RULES: CapabilityRule[] = [
  // Reasoning families: model names that advertise a thinking/reasoning mode.
  { key: 'reasoning', test: /(^|[-_./])(r1|o1|o3|o4|reasoner|reasoning|thinking|qwq|qvq)([-_./]|$)|deepseek-r|qwen3/i },
  // Vision / multimodal families.
  { key: 'vision', test: /(vl|vision|omni|multimodal|image|gpt-4o|gpt-4\.1|claude-(3|4)|gemini)/i },
  // Chat families that support tool/function calling in practice.
  { key: 'tools', test: /(gpt-|claude|qwen|glm|deepseek|kimi|moonshot|mistral|llama|command|gemini|grok|doubao|minimax|yi-)/i },
  // Models with a built-in search / online mode.
  { key: 'search', test: /(search|sonar|perplexity|online|web)/i },
]

/** Chinese display name for one canonical tag; unknown tags render as-is. */
export function capabilityLabel(key: string): string {
  const labels = copy.pages.models.capabilities as Record<string, string>
  return labels[key] ?? key
}

/**
 * Canonical server tags in display order. Unknown or duplicate tags are
 * dropped; an absent or empty input returns an empty list.
 */
export function normalizeCapabilities(
  provided: readonly string[] | null | undefined,
): CapabilityKey[] {
  if (!provided || provided.length === 0) return []
  const present = new Set(provided.map((tag) => tag.trim().toLowerCase()))
  return CAPABILITY_KEYS.filter((key) => present.has(key))
}

/** Capability tags: server metadata first, name heuristics only as a fallback. */
export function capabilitiesOf(
  model: string,
  provided?: readonly string[] | null,
): CapabilityKey[] {
  const fromServer = normalizeCapabilities(provided)
  if (fromServer.length > 0) return fromServer
  return RULES.filter((rule) => rule.test.test(model)).map((rule) => rule.key)
}

/** Keep models matching any selected capability (empty selection keeps all). */
export function matchesCapabilities(
  model: string,
  selected: readonly CapabilityKey[],
  provided?: readonly string[] | null,
): boolean {
  if (selected.length === 0) return true
  const tags = capabilitiesOf(model, provided)
  return selected.some((key) => tags.includes(key))
}
