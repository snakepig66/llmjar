import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'

import {
  ChannelModelsEditor,
  selectableUpstream,
} from '@/features/seller/ChannelModelsEditor'
import type {
  PoolModelOption,
  SellerModelConfig,
  UpstreamModelOption,
} from '@/features/seller/api'

const zeroPrice = {
  input_micro_per_mtok: 0,
  output_micro_per_mtok: 0,
  cache_read_micro_per_mtok: 0,
  cache_write_micro_per_mtok: 0,
}

const perCallPool: PoolModelOption[] = [
  {
    model: 'gpt-image-1',
    vendor: 'openai',
    price: zeroPrice,
    per_call_price_micro: 2_000_000,
  },
]

const perCallUpstream: UpstreamModelOption[] = [
  { upstream: 'gpt-image-1', suggested_model: 'gpt-image-1', priced: true },
]

function Harness({
  initial = [] as SellerModelConfig[],
  upstream = perCallUpstream,
  pool = perCallPool,
  coefficients,
}: {
  initial?: SellerModelConfig[]
  upstream?: UpstreamModelOption[]
  pool?: PoolModelOption[]
  coefficients?: Record<string, number>
}) {
  const [value, setValue] = useState<SellerModelConfig[]>(initial)
  return (
    <>
      <ChannelModelsEditor
        upstream={upstream}
        pool={pool}
        coefficients={coefficients}
        value={value}
        onChange={setValue}
      />
      <output data-testid="value">{JSON.stringify(value)}</output>
    </>
  )
}

function current(): SellerModelConfig[] {
  return JSON.parse(screen.getByTestId('value').textContent ?? '[]') as SellerModelConfig[]
}

afterEach(cleanup)

describe('ChannelModelsEditor per-call models', () => {
  it('still ticks a matched per-call suggestion when the payload omits priced', () => {
    expect(
      selectableUpstream(
        [{ upstream: 'gpt-image-1', suggested_model: 'gpt-image-1', priced: false }],
        {},
        perCallPool,
      ),
    ).toEqual([{ upstream: 'gpt-image-1', model: 'gpt-image-1' }])
  })

  it('ticks a matched per-call upstream model and shows its per-call price', () => {
    render(<Harness />)

    fireEvent.click(screen.getByLabelText('gpt-image-1'))

    expect(current()).toEqual([
      { model: 'gpt-image-1', upstream_model: 'gpt-image-1', multiplier_milli: 1000 },
    ])
    expect(screen.getByText(/按次 ¥2\.00 \/ 次/)).toBeTruthy()
    expect(screen.getByTestId('derived-gpt-image-1').textContent).toContain('¥2.00')
    expect(screen.queryByText('平台暂无此模型价格')).toBeNull()
  })

  it('selects a pool-only per-call model and previews at the chosen multiplier and coefficient', () => {
    render(
      <Harness
        upstream={[]}
        pool={perCallPool}
        coefficients={{ 'gpt-image-1': 500 }}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '从模型池选择' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/按次 ¥2\.00 \/ 次/)).toBeTruthy()
    fireEvent.click(within(dialog).getByLabelText('pool gpt-image-1'))
    fireEvent.click(within(dialog).getByRole('button', { name: '添加 1 个' }))

    expect(current()).toEqual([
      { model: 'gpt-image-1', upstream_model: 'gpt-image-1', multiplier_milli: 1000 },
    ])
    // 1.00x × coefficient 0.5: 2.00 × 1.00 × 0.5 = ¥1.00 per image.
    expect(screen.getByTestId('derived-gpt-image-1').textContent).toContain('¥1.00')
    expect(screen.getByText(/实际价格（元 \/ 次）/)).toBeTruthy()

    fireEvent.change(screen.getByLabelText('gpt-image-1 倍率'), {
      target: { value: '0.5' },
    })
    expect(current()[0]).toEqual({
      model: 'gpt-image-1',
      upstream_model: 'gpt-image-1',
      multiplier_milli: 500,
    })
    // 0.50x × coefficient 0.5: 2.00 × 0.50 × 0.5 = ¥0.50 per image.
    expect(screen.getByTestId('derived-gpt-image-1').textContent).toContain('¥0.50')
  })

  it('saves a per-call config with only model, upstream and multiplier fields', () => {
    render(<Harness />)

    fireEvent.click(screen.getByLabelText('gpt-image-1'))
    const [config] = current()

    expect(Object.keys(config).sort()).toEqual([
      'model',
      'multiplier_milli',
      'upstream_model',
    ])
    expect(config).toEqual({
      model: 'gpt-image-1',
      upstream_model: 'gpt-image-1',
      multiplier_milli: 1000,
    })
  })
})
