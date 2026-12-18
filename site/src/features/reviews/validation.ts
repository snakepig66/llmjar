/**
 * 评价表单的前端校验与 URL 安全检查。
 *
 * 后端是最终裁判（rating 1..5、内容 ≤1000 个字符（rune）、图片 ≤3 个且必须
 * 是 https URL）；这里提前拦住明显错误，并用同一套规则过滤展示用的图片链接，
 * 避免把非 https 地址渲染成可点击外链。
 */

export const REVIEW_CONTENT_MAX = 1000
export const REVIEW_IMAGES_MAX = 3
export const REVIEW_RATING_MIN = 1
export const REVIEW_RATING_MAX = 5

/** 只接受带主机名的 https 地址；空白或其它协议一律拒绝。 */
export function isHttpsUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed || /\s/.test(trimmed)) return false
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:' && parsed.host !== ''
  } catch {
    return false
  }
}

/** 按码点计数，和后端 utf8.RuneCountInString 的 1000 字口径一致。 */
export function contentLength(text: string): number {
  return Array.from(text).length
}

/** 图片链接按行拆分：去掉空行与首尾空白；每行只写一个链接。 */
export function imageUrlsFromText(raw: string): string[] {
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
}

export type ReviewImageIssue = 'tooMany' | 'invalid'

export interface ReviewDraftInput {
  rating: number
  content: string
  imageText: string
}

export interface ReviewDraftIssues {
  rating?: 'invalid'
  content?: 'tooLong'
  images?: ReviewImageIssue
}

/** 校验评价草稿；只返回有问题的字段，全部合法时返回空对象。 */
export function validateReviewDraft(input: ReviewDraftInput): ReviewDraftIssues {
  const issues: ReviewDraftIssues = {}

  if (
    !Number.isInteger(input.rating) ||
    input.rating < REVIEW_RATING_MIN ||
    input.rating > REVIEW_RATING_MAX
  ) {
    issues.rating = 'invalid'
  }

  if (contentLength(input.content.trim()) > REVIEW_CONTENT_MAX) {
    issues.content = 'tooLong'
  }

  const images = imageUrlsFromText(input.imageText)
  if (images.length > REVIEW_IMAGES_MAX) {
    issues.images = 'tooMany'
  } else if (images.some((url) => !isHttpsUrl(url))) {
    issues.images = 'invalid'
  }

  return issues
}

/** 展示用：只保留可安全渲染的 https 图片链接，顺序不变。 */
export function safeReviewImages(images: readonly string[] | undefined): string[] {
  return (images ?? []).filter((url) => typeof url === 'string' && isHttpsUrl(url))
}
