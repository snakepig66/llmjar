/**
 * Safe icon renderer for custom OAuth providers.
 *
 * controller/misc.go passes the admin-configured `icon` string through
 * /api/status unchanged (model/custom_oauth_provider.go documents it as an
 * @lobehub/icons name). Legacy string rendering must not reach the DOM as
 * markup, so the value is interpreted as:
 *  1. an http(s) or site-relative image URL, rendered through <img>;
 *  2. a known brand key / @lobehub icon name, rendered through a static
 *     component map whose chunks Vite emits per icon (lazy, so the public
 *     login entry does not ship every brand SVG);
 *  3. otherwise the provider name's first letter inside a neutral badge.
 */

import {
  Suspense,
  lazy,
  useEffect,
  useState,
  type ComponentType,
  type LazyExoticComponent,
  type ReactNode,
} from 'react'

import { GithubMark } from './github-button'
import { GoogleMark } from './google-button'
import { LinuxDOMark } from './linuxdo-button'

type LobeIconComponent = LazyExoticComponent<ComponentType<{ size?: number | string }>>

interface LobeIconEntry {
  mono: LobeIconComponent
  color?: LobeIconComponent
}

const LOBE_ICONS: Record<string, LobeIconEntry> = {
  openai: {
    mono: lazy(() => import('@lobehub/icons/es/OpenAI/components/Mono.js')),
  },
  claude: {
    mono: lazy(() => import('@lobehub/icons/es/Claude/components/Mono.js')),
    color: lazy(() => import('@lobehub/icons/es/Claude/components/Color.js')),
  },
  anthropic: {
    mono: lazy(() => import('@lobehub/icons/es/Claude/components/Mono.js')),
    color: lazy(() => import('@lobehub/icons/es/Claude/components/Color.js')),
  },
  gemini: {
    mono: lazy(() => import('@lobehub/icons/es/Gemini/components/Mono.js')),
    color: lazy(() => import('@lobehub/icons/es/Gemini/components/Color.js')),
  },
  microsoft: {
    mono: lazy(() => import('@lobehub/icons/es/Microsoft/components/Mono.js')),
    color: lazy(() => import('@lobehub/icons/es/Microsoft/components/Color.js')),
  },
  apple: {
    mono: lazy(() => import('@lobehub/icons/es/Apple/components/Mono.js')),
  },
  alibaba: {
    mono: lazy(() => import('@lobehub/icons/es/Alibaba/components/Mono.js')),
    color: lazy(() => import('@lobehub/icons/es/Alibaba/components/Color.js')),
  },
  tencent: {
    mono: lazy(() => import('@lobehub/icons/es/Tencent/components/Mono.js')),
    color: lazy(() => import('@lobehub/icons/es/Tencent/components/Color.js')),
  },
}

const BRAND_MARKS: Record<string, () => ReactNode> = {
  github: () => <GithubMark />,
  google: () => <GoogleMark />,
  linuxdo: () => <LinuxDOMark />,
}

/** Only https/http images and same-origin paths are accepted. */
function imageSource(icon: string): string | null {
  const value = icon.trim()
  if (!value) return null
  if (value.startsWith('/') && !value.startsWith('//')) return value
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.toString()
  } catch {
    return null
  }
  return null
}

export interface OAuthProviderMarkProps {
  /** status.custom_oauth_providers[].icon (image URL, brand key or lobehub name). */
  icon?: string
  /** Provider display name; also the fallback letter when no icon resolves. */
  name: string
}

export function OAuthProviderMark(props: OAuthProviderMarkProps): ReactNode {
  const icon = (props.icon ?? '').trim()
  const [imageFailed, setImageFailed] = useState(false)
  const letter = props.name.trim().charAt(0).toUpperCase() || '?'

  useEffect(() => {
    setImageFailed(false)
  }, [icon])

  const image = imageSource(icon)
  if (image && !imageFailed) {
    return (
      <span
        aria-hidden="true"
        className="inline-flex h-4 w-4 shrink-0 items-center justify-center"
      >
        <img
          src={image}
          alt=""
          width={16}
          height={16}
          referrerPolicy="no-referrer"
          className="h-4 w-4 rounded-[3px] object-contain"
          onError={() => setImageFailed(true)}
        />
      </span>
    )
  }

  if (icon) {
    const mark = BRAND_MARKS[icon.toLowerCase()]
    if (mark) {
      return (
        <span
          aria-hidden="true"
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center"
        >
          {mark()}
        </span>
      )
    }
    const [rawBase = '', rawVariant = ''] = icon.split('.')
    const entry = LOBE_ICONS[rawBase.trim().toLowerCase()]
    if (entry) {
      const Icon =
        rawVariant.trim().toLowerCase() === 'color' && entry.color
          ? entry.color
          : entry.mono
      return (
        <span
          aria-hidden="true"
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center"
        >
          <Suspense fallback={<FallbackLetter letter={letter} />}>
            <Icon size={16} />
          </Suspense>
        </span>
      )
    }
  }

  return <FallbackLetter letter={letter} />
}

function FallbackLetter({ letter }: { letter: string }) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] bg-brand-soft text-[10px] font-semibold leading-none text-brand-ink"
    >
      {letter}
    </span>
  )
}
