import { useMemo } from 'react'
import { encode } from 'uqr'

/**
 * QR code for the TOTP enrollment URI (`qr_code_data`).
 *
 * Rendered as an inline SVG path instead of injecting the library's SVG
 * string, so the page never uses dangerouslySetInnerHTML for a credential
 * payload. The otpauth URI stays inside this component and is not logged.
 */
export function TwoFactorQrCode(props: { value: string; label: string }) {
  const matrix = useMemo(() => {
    try {
      const { data } = encode(props.value, { ecc: 'M', border: 1 })
      const size = data.length
      let path = ''
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          if (data[y]?.[x]) path += `M${x} ${y}h1v1h-1Z`
        }
      }
      return { path, size }
    } catch {
      return null
    }
  }, [props.value])

  if (!matrix) return null

  return (
    <svg
      role="img"
      aria-label={props.label}
      viewBox={`0 0 ${matrix.size} ${matrix.size}`}
      className="h-44 w-44"
      shapeRendering="crispEdges"
    >
      <rect width={matrix.size} height={matrix.size} fill="#ffffff" />
      <path d={matrix.path} fill="#0b0f19" />
    </svg>
  )
}
