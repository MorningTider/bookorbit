import { followReviewDetail, type JobExtra } from '@bookorbit/types'
import { i18n } from '@/i18n'

const { t } = i18n.global
export const legacyCatalogChange = '下载期间源目录已变化，请重新检查'

export function followChapterMessage(reason: string | null, extra?: JobExtra | null) {
  const position = extra?.chapterPosition
  if (!position) return null
  if (reason === 'chapter-length' && extra.expectedLength)
    return t('bookFollow.lengthAt', { position, expected: extra.expectedLength, actual: extra.actualLength })
  if (reason === 'chapter-duplicate' && extra.duplicateChapterPosition)
    return t('bookFollow.duplicateAt', { position, duplicate: extra.duplicateChapterPosition })
  if (reason === 'chapter-empty') return t('bookFollow.emptyAt', { position })
  if (reason === 'chapter-image') return t('bookFollow.imageAt', { position })
  if (reason === 'chapter-changed' || reason === 'catalog-shrank') return t('bookFollow.conflictAt', { position })
  return null
}

function describeMessage(message: string | null | undefined) {
  if (message === legacyCatalogChange) return t('bookFollow.catalogChanged')
  if (message === '番茄完结信息与末章不一致，稍后重新检查') return t('jobsArea.types.book-follow.reasons.catalog-final-mismatch')
  const detail = followReviewDetail(message)
  if (!detail) return message
  return (
    followChapterMessage(detail.reason, {
      chapterPosition: detail.position,
      duplicateChapterPosition: detail.duplicatePosition,
      expectedLength: detail.expected,
      actualLength: detail.actual,
    }) ?? t(`jobsArea.types.book-follow.reasons.${detail.reason}`)
  )
}

export function describeFollowReview(lastError?: string | null, reviewReason?: string | null) {
  const error = describeMessage(lastError)
  const review = describeMessage(reviewReason)
  return error && review && error !== review ? `${error} ${review}` : error || review
}
