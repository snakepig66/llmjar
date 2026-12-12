/**
 * Shared ECharts appearance for every chart on the site.
 *
 * ECharts takes colours as strings, so the palette is spelled out here once
 * instead of in five chart files. The values mirror the CSS tokens in
 * styles.css; `--color-brand` is #3b5bff (not the old #4d6bfe that used to
 * leak into the charts).
 */

export const chartColor = {
  brand: '#3b5bff',
  brandHover: '#2b48eb',
  /** Brand at 6% for the axis-hover band. */
  brandBand: 'rgba(59, 91, 255, 0.06)',
  /** Brand at 24% → 1% for area fills. */
  brandAreaTop: 'rgba(59, 91, 255, 0.24)',
  brandAreaBottom: 'rgba(59, 91, 255, 0.01)',
  brandPointer: 'rgba(59, 91, 255, 0.35)',
  /** Inactive categorical slot: muted ink. */
  muted: '#a3a8b3',
  /** Headline ink for the dark tooltip. */
  ink: '#0b0f19',
  ink2: '#475569',
  ink3: '#616e80',
  line: '#e2e8f0',
  lineSoft: '#eef2f8',
  surface: '#ffffff',
  onInk: '#f8fafc',
  /** Status hues: ok / warn / danger. */
  ok: '#16a34a',
  warn: '#f59e0b',
  danger: '#d9303a',
} as const

/** Categorical slots for stacked series: brand first, then distinct hues. */
export const chartPalette = [
  '#3b5bff',
  '#34c3a2',
  '#f2a93b',
  '#9a6bff',
  '#4bb3ff',
  '#f272a1',
  '#7ac145',
  '#c98a2d',
] as const

export const chartFont = "'Inter Variable', 'Inter', -apple-system, 'PingFang SC', sans-serif"

/** Axis label style; pass `fontSize` to keep a chart's own size. */
export function axisLabel(fontSize = 12) {
  return { color: chartColor.ink3, fontSize, fontFamily: chartFont }
}

/** Category and value axes on the light grid. */
export const categoryAxis = {
  axisTick: { show: false },
  axisLine: { lineStyle: { color: chartColor.line } },
}

export const valueAxis = {
  splitLine: { lineStyle: { color: chartColor.line } },
}

/** Light tooltip: white card, one hairline, no shadow. */
export const lightTooltip = {
  backgroundColor: chartColor.surface,
  borderColor: chartColor.line,
  borderWidth: 1,
  padding: [10, 12] as [number, number],
  extraCssText: 'border-radius:12px;box-shadow:none;',
  textStyle: { color: chartColor.ink2, fontSize: 12, fontFamily: chartFont },
  axisPointer: { type: 'shadow' as const, shadowStyle: { color: chartColor.brandBand } },
}

/** Dark tooltip for the console usage chart. */
export const darkTooltip = {
  backgroundColor: chartColor.ink,
  borderColor: 'rgba(255,255,255,0.12)',
  borderWidth: 1,
  padding: [10, 12] as [number, number],
  extraCssText: 'border-radius:12px;box-shadow:0 12px 28px rgba(15,23,42,0.28);',
  textStyle: { color: chartColor.onInk, fontSize: 12, fontFamily: chartFont },
}

/** Legend row pinned to the bottom of a bar chart. */
export const bottomLegend = {
  bottom: 0,
  icon: 'roundRect',
  itemWidth: 10,
  itemHeight: 10,
  textStyle: { color: chartColor.ink3, fontSize: 12, fontFamily: chartFont },
}
