import { describe, expect, it } from 'vitest'

import {
  CAPABILITY_KEYS,
  capabilitiesOf,
  capabilityLabel,
  matchesCapabilities,
  normalizeCapabilities,
} from './capabilities'

describe('capabilitiesOf', () => {
  it('detects reasoning model families', () => {
    expect(capabilitiesOf('deepseek-r1')).toContain('reasoning')
    expect(capabilitiesOf('o3-mini')).toContain('reasoning')
    expect(capabilitiesOf('qwen3-235b-a22b')).toContain('reasoning')
    expect(capabilitiesOf('deepseek-chat')).not.toContain('reasoning')
  })

  it('detects vision and search families by name', () => {
    expect(capabilitiesOf('qwen2.5-vl-72b')).toContain('vision')
    expect(capabilitiesOf('gpt-4o')).toContain('vision')
    expect(capabilitiesOf('sonar-pro')).toContain('search')
  })

  it('tags chat families as tool-capable', () => {
    expect(capabilitiesOf('deepseek-chat')).toContain('tools')
    expect(capabilitiesOf('claude-sonnet-4')).toContain('tools')
  })

  it('returns no tags for an unknown name without server metadata', () => {
    expect(capabilitiesOf('zzz-unknown')).toEqual([])
  })

  it('prefers server tags over name heuristics even when the name looks reasoning', () => {
    expect(capabilitiesOf('deepseek-r1', ['text', 'tools'])).toEqual(['text', 'tools'])
    expect(capabilitiesOf('deepseek-r1', ['text', 'tools'])).not.toContain('reasoning')
  })

  it('returns server tags in canonical order and drops duplicates and unknown tags', () => {
    expect(
      capabilitiesOf('zzz-unknown', ['tools', 'text', 'tools', 'legacy-tag', 'cache']),
    ).toEqual(['text', 'tools', 'cache'])
  })

  it('falls back to name heuristics when the server returned no usable tags', () => {
    expect(capabilitiesOf('deepseek-r1', [])).toContain('reasoning')
    expect(capabilitiesOf('deepseek-r1', ['legacy-tag'])).toContain('reasoning')
    expect(capabilitiesOf('deepseek-r1', undefined)).toContain('reasoning')
  })
})

describe('normalizeCapabilities', () => {
  it('returns an empty list for absent or empty input', () => {
    expect(normalizeCapabilities(undefined)).toEqual([])
    expect(normalizeCapabilities(null)).toEqual([])
    expect(normalizeCapabilities([])).toEqual([])
  })

  it('keeps every canonical tag in display order', () => {
    expect(normalizeCapabilities([...CAPABILITY_KEYS].reverse())).toEqual([...CAPABILITY_KEYS])
  })
})

describe('capabilityLabel', () => {
  it('has a Chinese name for every canonical tag', () => {
    expect(CAPABILITY_KEYS.map(capabilityLabel)).toEqual([
      '文本',
      '推理',
      '视觉',
      '视频',
      '音频',
      '工具',
      '联网搜索',
      '图像生成',
      '向量',
      '重排',
      '缓存',
    ])
  })

  it('renders an unknown tag as-is', () => {
    expect(capabilityLabel('legacy-tag')).toBe('legacy-tag')
  })
})

describe('matchesCapabilities', () => {
  it('keeps every model when nothing is selected', () => {
    expect(matchesCapabilities('deepseek-chat', [])).toBe(true)
  })

  it('matches any selected capability (OR semantics)', () => {
    expect(matchesCapabilities('deepseek-r1', ['reasoning'])).toBe(true)
    expect(matchesCapabilities('deepseek-r1', ['vision'])).toBe(false)
    expect(matchesCapabilities('qwen2.5-vl-72b', ['reasoning', 'vision'])).toBe(true)
  })

  it('filters by the server tags instead of the model name when they are present', () => {
    expect(matchesCapabilities('deepseek-r1', ['reasoning'], ['text', 'vision'])).toBe(false)
    expect(matchesCapabilities('zzz-unknown', ['vision'], ['text', 'vision'])).toBe(true)
  })
})
