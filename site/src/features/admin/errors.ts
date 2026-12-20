/**
 * 运营后台错误文案。
 *
 * admin 接口用上游信封，错误 message 是英文；这里按语义翻译成中文，
 * 状态码兜底，绝不把英文原文直接展示给用户。
 */

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

const errors = copy.pages.adminCommon.errors
const subscriptionErrors = copy.pages.adminSubscriptions.errors
const oauthErrors = copy.pages.adminOAuth.form.errors
const noticeErrors = copy.pages.adminNotices.errors
const orderErrors = copy.pages.adminOrders.errors
const redemptionErrors = copy.pages.adminRedemptions.errors
const auditErrors = copy.pages.adminAudit.errors
const ledgerErrors = copy.pages.adminSiteLedger.errors
const sidebarAdsErrors = copy.pages.adminSidebarAds.errors
const adSlotErrors = copy.pages.adminAdSlots.errors
const adSlotConfigValidation = copy.pages.adminAdSlots.config.validation
const scErrors = copy.pages.adminScShop.errors
const scConfigValidation = copy.pages.adminScShop.reviewConfig.validation
const reviewRemovalErrors = copy.pages.adminReviews.removalConfig.errors
const directIpErrors = copy.pages.adminDirectIp.errors
const invoiceErrors = copy.pages.adminInvoices.errors
const applicationErrors = copy.pages.adminApplications.errors
const wafErrors = copy.pages.adminWaf.errors
const growthErrors = copy.pages.adminGrowth.errors
const growthAdjust = copy.pages.adminGrowth.adjust
const CJK = /[\u4e00-\u9fff]/

function match(raw: string, needles: string[]): boolean {
  const lower = raw.toLowerCase()
  return needles.some((needle) => lower.includes(needle))
}

export function adminErrorMessage(error: unknown): string {
  const apiError = error instanceof ApiError ? error : null
  const raw = apiError?.message ?? (error instanceof Error ? error.message : '')
  if (raw && CJK.test(raw)) return raw
  const normalized = raw.trim().toLowerCase()

  if (match(raw, ['root privileges', 'root auth'])) return errors.forbidden
  // 成长等级配置：先匹配成长相关文案，避免 level / name / min_growth 等通用
  // 措辞被其它模块的规则先行截获。
  if (match(raw, ['invalid growth tiers payload', 'invalid growth tiers request'])) {
    return growthErrors.invalidPayload
  }
  // 成长值调整：后端文案与成长等级配置彼此独立，先按更具体的措辞匹配，
  // 避免被下面“等级/名称/原因”一类的通用规则截获。
  if (match(raw, ['invalid growth adjustment payload'])) {
    return growthErrors.invalidPayload
  }
  if (match(raw, ['growth user_id must be a positive integer'])) {
    return growthAdjust.validation.userId
  }
  if (match(raw, ['growth delta must not be zero', 'growth delta is out of range'])) {
    return growthAdjust.validation.delta
  }
  if (match(raw, ['growth reason must not exceed'])) {
    return growthAdjust.validation.reasonTooLong
  }
  if (match(raw, ['growth adjustment user not found'])) {
    return growthAdjust.errors.notFound
  }
  if (
    match(raw, [
      'growth must not become negative',
      'would make the total negative',
    ])
  ) {
    return growthAdjust.errors.belowZero
  }
  if (match(raw, ['failed to adjust growth'])) {
    return growthAdjust.errors.failed
  }
  // 荣誉勋章配置：文案与等级/调整都不同，按更具体的措辞匹配。
  const medalCopy = copy.pages.adminGrowth.medals
  if (match(raw, ['invalid growth medals payload'])) return medalCopy.errors.invalidPayload
  if (match(raw, ['medals must contain at most'])) return medalCopy.validation.count
  // 勋章自己的文案以 "code at index" / "medal name at index" 等开头；发票与广告
  // 位也用 "... at index"，所以这里必须按开头匹配，不能用子串截获。
  if (normalized.startsWith('code at index')) {
    if (match(raw, ['is duplicated'])) return medalCopy.validation.codeDuplicate
    if (match(raw, ['lower-case slug'])) return medalCopy.validation.codeSlug
    return medalCopy.validation.codeFormat
  }
  if (normalized.startsWith('medal name at index')) {
    return match(raw, ['must not exceed'])
      ? medalCopy.validation.nameTooLong
      : medalCopy.validation.nameRequired
  }
  if (normalized.startsWith('description at index')) return medalCopy.validation.descriptionTooLong
  if (normalized.startsWith('icon at index')) return medalCopy.validation.iconTooLong
  if (match(raw, ['medal min_growth at index'])) return medalCopy.validation.minGrowthFormat
  if (match(raw, ['medal sort at index'])) return medalCopy.validation.sortFormat
  if (match(raw, ['failed to load growth medals'])) return medalCopy.errors.load
  if (match(raw, ['failed to save growth medals'])) return medalCopy.errors.save
  if (match(raw, ['tiers must contain between 1 and 20', 'tiers must contain'])) {
    return growthErrors.tiersCount
  }
  if (
    match(raw, [
      'tier levels must be strictly ascending',
      'levels must be strictly ascending',
      'level at index',
      'level must be between 1 and 99',
    ])
  ) {
    return growthErrors.levelInvalid
  }
  if (
    match(raw, [
      'first tier must start at min_growth 0',
      'min_growth at index',
      'min_growth must be between',
      'min_growth must not exceed',
      'min_growth must be 0',
      'first tier',
    ])
  ) {
    return growthErrors.minGrowthInvalid
  }
  // 成长等级的 name 文案以 "name at index" 开头；发票类型是 "kind name at index"，
  // 不能用宽泛的子串匹配，避免截获发票配置的错误文案。
  if (normalized.startsWith('name at index')) {
    if (match(raw, ['must not exceed'])) return growthErrors.nameTooLong
    return growthErrors.nameInvalid
  }
  if (normalized.startsWith('benefits at index') || match(raw, ['benefits must not exceed'])) {
    return growthErrors.benefitsTooLong
  }
  if (match(raw, ['failed to load growth tiers', 'failed to load tiers'])) {
    return growthErrors.loadTiers
  }
  if (match(raw, ['failed to save growth tiers', 'failed to update growth tiers'])) {
    return growthErrors.saveFailed
  }
  if (
    match(raw, [
      'model is referenced by a channel model',
      'model is referenced by an active seller channel',
      'model is referenced by a seller channel',
      'model is in use',
    ])
  ) {
    return errors.modelInUse
  }
  if (match(raw, ['effective_at must not be earlier'])) return errors.effectivePast
  if (match(raw, ['price version already exists', 'per-call price version already exists'])) {
    return errors.versionExists
  }
  if (match(raw, ['tier must be'])) return errors.tierInvalid
  if (match(raw, ['prices must be >= 0', 'unit_price_micro must be >= 0'])) {
    return errors.priceNegative
  }
  if (match(raw, ['model, vendor and tier are required'])) return errors.invalidBody
  if (match(raw, ['effective_at must be rfc3339'])) return errors.invalidBody
  if (match(raw, ['item must be search or fetch'])) return errors.invalidBody
  if (match(raw, ['vendor is required'])) return errors.invalidBody
  if (match(raw, ['calendar reload failed'])) return errors.calendarReload
  if (match(raw, ['invalid kind', 'kind must be'])) return errors.holidayKind
  if (match(raw, ['invalid date', 'date must be'])) return errors.holidayDate
  if (match(raw, ['year must be yyyy'])) return errors.invalidBody
  if (match(raw, ['administrators cannot review their own payout', 'operate on their own payout'])) {
    return errors.selfReview
  }
  if (match(raw, ['payout is not in a pending state'])) return errors.payoutNotPending
  if (match(raw, ['payout not found'])) return errors.payoutNotFound
  if (match(raw, ['not reversible'])) return errors.notReversible
  if (match(raw, ['already reversed'])) return errors.alreadyReversed
  if (match(raw, ['no buyer matches this code'])) return errors.deanonNotFound
  if (match(raw, ['request_id is required'])) return errors.requestIdRequired
  if (match(raw, ['review not found'])) return errors.reviewNotFound
  if (match(raw, ['invalid review id'])) return errors.reviewInvalidId
  if (match(raw, ['status must be visible or hidden'])) return errors.reviewStatusInvalid
  if (match(raw, ['notice not found', 'system notice not found'])) return noticeErrors.notFound
  if (match(raw, ['invalid notice id'])) return errors.invalidBody
  if (match(raw, ['invalid sidebar ads payload'])) return sidebarAdsErrors.payload
  if (match(raw, ['failed to save sidebar ads'])) return sidebarAdsErrors.saveFailed
  if (
    match(raw, [
      'sidebar ads support at most 3 image slots',
      'sidebar ads support at most 3 text slots',
    ])
  ) {
    return sidebarAdsErrors.tooManySlots
  }
  if (match(raw, ['sidebar ads image slot'])) {
    if (match(raw, ['invalid or unsafe image url'])) return sidebarAdsErrors.imageUrlInvalid
    if (match(raw, ['has a url but no image'])) return sidebarAdsErrors.imageUrlWithoutImage
    if (match(raw, ['invalid or unsafe url'])) return sidebarAdsErrors.imageLinkInvalid
    return sidebarAdsErrors.payload
  }
  if (match(raw, ['sidebar ads text slot'])) {
    if (match(raw, ['cannot exceed'])) return sidebarAdsErrors.textTooLong
    if (match(raw, ['has a url but no text'])) return sidebarAdsErrors.textWithoutText
    if (match(raw, ['invalid or unsafe url'])) return sidebarAdsErrors.textLinkInvalid
    return sidebarAdsErrors.payload
  }
  if (match(raw, ['sidebar ads manual_expires contains an invalid slot'])) {
    return sidebarAdsErrors.expiryInvalidSlot
  }
  if (match(raw, ['sidebar ads manual_expires for slot'])) {
    return sidebarAdsErrors.expiryPast
  }
  if (match(raw, ['sidebar ads rentable contains an invalid slot'])) {
    return sidebarAdsErrors.rentableInvalid
  }
  if (match(raw, ['failed to load ad slot status'])) return adSlotErrors.loadStatus
  if (match(raw, ['failed to load ad orders', 'failed to load ad slots'])) {
    return adSlotErrors.loadOrders
  }
  if (match(raw, ['ad order not found'])) return adSlotErrors.orderNotFound
  if (match(raw, ['only pending review ad orders can be approved'])) {
    return adSlotErrors.notPendingApprove
  }
  if (match(raw, ['only pending review ad orders can be rejected'])) {
    return adSlotErrors.notPendingReject
  }
  if (
    match(raw, [
      'only pending review ad orders can be edited',
      'only pending review ad orders can be cancelled',
      'ad order is not pending review',
    ])
  ) {
    return adSlotErrors.notPending
  }
  if (match(raw, ['ad slot sales are not enabled'])) return adSlotErrors.saleDisabled
  if (match(raw, ['ad slot is not rentable'])) return adSlotErrors.notRentable
  if (match(raw, ['ad slot has a pending order'])) return adSlotErrors.slotPending
  if (match(raw, ['ad slot is occupied'])) return adSlotErrors.slotOccupied
  if (match(raw, ['ad slot is no longer available'])) return adSlotErrors.slotUnavailable
  if (match(raw, ['ad slot is no longer held by this order'])) return adSlotErrors.slotNotHeld
  if (match(raw, ['insufficient balance'])) return adSlotErrors.insufficientBalance
  if (match(raw, ['days must be between'])) return adSlotErrors.daysRange
  if (match(raw, ['invalid ad slot sale config payload'])) return adSlotErrors.invalidPayload
  if (match(raw, ['invalid ad slot'])) return adSlotErrors.invalidSlot
  if (
    match(raw, [
      'invalid ad order payload',
      'invalid ad order materials payload',
      'invalid ad order id',
      'invalid ad order rejection payload',
      'invalid order status',
      'invalid ad slot price or duration',
      'invalid metrics payload',
      'invalid days parameter',
    ])
  ) {
    return adSlotErrors.invalidPayload
  }
  if (match(raw, ['reject reason must not exceed'])) return adSlotErrors.rejectReasonTooLong
  if (match(raw, ['image_price_micro_per_day must not be negative'])) {
    return adSlotErrors.imagePriceNegative
  }
  if (match(raw, ['image_price_micro_per_day must be positive'])) {
    return adSlotErrors.imagePricePositive
  }
  if (match(raw, ['image_price_micro_per_day exceeds the supported wallet limit'])) {
    return adSlotErrors.priceTooHigh
  }
  if (match(raw, ['text_price_micro_per_day must not be negative'])) {
    return adSlotErrors.textPriceNegative
  }
  if (match(raw, ['text_price_micro_per_day must be positive'])) {
    return adSlotErrors.textPricePositive
  }
  if (match(raw, ['text_price_micro_per_day exceeds the supported wallet limit'])) {
    return adSlotErrors.priceTooHigh
  }
  if (match(raw, ['min_days must be at least 1', 'min_days must not exceed 365'])) {
    return adSlotConfigValidation.minDaysInvalid
  }
  if (match(raw, ['max_days must be greater than or equal to min_days'])) {
    return adSlotConfigValidation.maxDaysTooSmall
  }
  if (match(raw, ['max_days must not exceed 365'])) {
    return adSlotConfigValidation.maxDaysInvalid
  }
  if (match(raw, ['total price exceeds the supported wallet limit'])) {
    return adSlotErrors.priceTooHigh
  }
  if (match(raw, ['failed to save ad slot sale config'])) return adSlotErrors.saveFailed
  if (
    match(raw, [
      'failed to process ad order',
      'failed to reserve balance',
      'failed to refund ad order payment',
    ])
  ) {
    return adSlotErrors.actionFailed
  }
  // WAF 封禁台账：先匹配封禁相关文案，避免 reason/minutes 等通用措辞
  // 被其他模块的规则先行截获（例如 SC 调整原因的 reason must not exceed）。
  if (match(raw, ['waf config'])) {
    if (match(raw, ['invalid', 'payload', 'malformed'])) return wafErrors.invalidConfigPayload
    if (match(raw, ['load'])) return wafErrors.loadConfig
    if (match(raw, ['save', 'failed'])) return wafErrors.saveConfigFailed
  }
  if (match(raw, ['default_ban_minutes'])) return wafErrors.defaultMinutesInvalid
  if (match(raw, ['already banned'])) return wafErrors.alreadyBanned
  if (match(raw, ['ip address is blocked', 'ip address blocked'])) {
    return wafErrors.ipBlocked
  }
  if (match(raw, ['ban is not active', 'only active ip bans', 'only active waf bans'])) {
    return wafErrors.notActive
  }
  if (match(raw, ['ban not found', 'ip ban does not exist', 'waf ban does not exist'])) {
    return wafErrors.notFound
  }
  if (match(raw, ['invalid waf ban id', 'invalid ip ban id', 'invalid ban id'])) {
    return wafErrors.invalidId
  }
  if (
    match(raw, [
      'invalid waf ban status',
      'invalid ip ban status',
      'invalid ban status',
      'ban status must be',
    ])
  ) {
    return wafErrors.invalidStatus
  }
  if (
    match(raw, [
      'invalid waf ban payload',
      'invalid ip ban payload',
      'invalid ban payload',
      'invalid waf ban request',
      'invalid ip ban request',
    ])
  ) {
    return wafErrors.invalidBody
  }
  if (match(raw, ['failed to load']) && match(raw, ['ban'])) return wafErrors.loadBans
  if (
    match(raw, ['failed to create ip ban', 'failed to ban', 'failed to lift', 'failed to unban'])
  ) {
    return wafErrors.actionFailed
  }
  if (
    match(raw, [
      'ip must be a valid',
      'ip must be valid',
      'ip must not be empty',
      'ip is required',
      'ip is invalid',
      'ip address is required',
      'ip address is invalid',
      'ip address must be',
      'invalid ip address',
    ])
  ) {
    return wafErrors.invalidIp
  }
  if (
    match(raw, [
      'minutes must be between 1 and 43200',
      'minutes must be 1 to 43200',
      'minutes must be in the range',
      'minutes must not exceed 43200',
      'invalid ban minutes',
    ])
  ) {
    return wafErrors.minutesInvalid
  }
  if (
    match(raw, [
      'reason must not exceed 255',
      'reason must be 1 to 255',
      'reason must be between 1 and 255',
      'ban reason must',
    ])
  ) {
    return wafErrors.reasonTooLong
  }
  if (
    match(raw, [
      'reason is required',
      'reason cannot be empty',
      'ban reason is required',
      'ban reason cannot be empty',
    ])
  ) {
    return wafErrors.reasonRequired
  }
  if (match(raw, ['failed to process']) && match(raw, ['ban'])) {
    return wafErrors.actionFailed
  }
  if (match(raw, ['failed to load sc shop items'])) return scErrors.loadItems
  if (match(raw, ['failed to load sc shop orders'])) return scErrors.loadOrders
  if (match(raw, ['failed to load review reward config'])) {
    return scErrors.loadReviewConfig
  }
  if (match(raw, ['sc shop item has pending orders'])) {
    return scErrors.itemHasPendingOrders
  }
  if (match(raw, ['sc shop item not found'])) return scErrors.itemNotFound
  if (match(raw, ['invalid sc shop item id'])) return scErrors.invalidItemId
  if (match(raw, ['invalid sc shop item payload'])) return scErrors.invalidItemPayload
  // SC item name messages are shared with other resources through the generic
  // `name` wording, so match them exactly instead of by substring.
  if (normalized === 'name is required') return scErrors.nameRequired
  if (normalized === 'name must not exceed 100 characters') return scErrors.nameTooLong
  if (match(raw, ['description must not exceed 500 characters'])) {
    return scErrors.descriptionTooLong
  }
  if (match(raw, ['price_sc must be between'])) return scErrors.priceRange
  if (match(raw, ['stock must be between -1 and 1000000000'])) return scErrors.stockRange
  if (match(raw, ['sort_order must be between 0 and 1000000'])) {
    return scErrors.sortOrderRange
  }
  if (match(raw, ['image_url must be an http(s) url or a site-relative path'])) {
    return scErrors.imageUrlInvalid
  }
  if (match(raw, ['image_url must not exceed 500 characters'])) {
    return scErrors.imageUrlTooLong
  }
  if (match(raw, ['failed to save sc shop item'])) return scErrors.saveItemFailed
  if (match(raw, ['failed to delete sc shop item'])) return scErrors.deleteItemFailed
  if (match(raw, ['invalid sc order status'])) return scErrors.invalidOrderStatus
  if (match(raw, ['invalid sc shop order payload'])) return scErrors.invalidOrderPayload
  if (match(raw, ['invalid sc shop order id'])) return scErrors.invalidOrderId
  if (match(raw, ['sc shop order not found'])) return scErrors.orderNotFound
  if (match(raw, ['only pending sc orders can be fulfilled'])) {
    return scErrors.notPendingFulfill
  }
  if (match(raw, ['only pending sc orders can be cancelled'])) {
    return scErrors.notPendingCancel
  }
  if (match(raw, ['sc shop order has already been refunded'])) {
    return scErrors.refundAlreadyApplied
  }
  if (match(raw, ['failed to fulfill sc shop order'])) return scErrors.fulfillFailed
  if (match(raw, ['failed to cancel sc shop order'])) return scErrors.cancelFailed
  if (match(raw, ['failed to process sc request'])) return scErrors.actionFailed
  if (match(raw, ['user not found'])) return scErrors.userNotFound
  if (match(raw, ['invalid sc adjustment payload'])) return scErrors.invalidAdjustPayload
  if (match(raw, ['user_id must be a positive integer'])) return scErrors.userIdInvalid
  if (match(raw, ['delta must not be zero'])) return scErrors.deltaZero
  if (match(raw, ['delta is out of range'])) return scErrors.deltaRange
  if (match(raw, ['reason must not exceed'])) return scErrors.reasonTooLong
  if (match(raw, ['insufficient sc balance'])) return scErrors.insufficientBalance
  if (match(raw, ['sc balance limit exceeded'])) return scErrors.balanceLimit
  if (match(raw, ['failed to adjust sc balance'])) return scErrors.adjustFailed
  if (match(raw, ['invalid review reward config payload'])) {
    return scErrors.invalidReviewConfig
  }
  if (
    match(raw, [
      'daily_reviews_per_channel must not be negative',
      'daily_reviews_per_channel must not exceed',
    ])
  ) {
    return scConfigValidation.dailyInvalid
  }
  if (
    match(raw, [
      'sc_review_reward must not be negative',
      'sc_review_reward must not exceed',
    ])
  ) {
    return scConfigValidation.rewardInvalid
  }
  if (match(raw, ['failed to save review reward config'])) {
    return scErrors.saveReviewConfigFailed
  }
  if (match(raw, ['invalid channel review config payload'])) {
    return reviewRemovalErrors.invalidPayload
  }
  if (
    match(raw, [
      'sc_remove_bad_cost must not be negative',
      'sc_remove_bad_cost must not exceed',
    ])
  ) {
    return reviewRemovalErrors.costInvalid
  }
  if (
    match(raw, [
      'bad_rating_threshold must not be negative',
      'bad_rating_threshold must not exceed',
    ])
  ) {
    return reviewRemovalErrors.thresholdInvalid
  }
  if (match(raw, ['failed to save channel review config'])) {
    return reviewRemovalErrors.saveFailed
  }
  if (match(raw, ['failed to load channel review config'])) {
    return reviewRemovalErrors.loadFailed
  }
  if (match(raw, ['invalid ip direct connection config payload'])) {
    return directIpErrors.invalidConfigPayload
  }
  if (match(raw, ['min_topup_cents must not be negative'])) {
    return directIpErrors.minNegative
  }
  if (match(raw, ['min_topup_cents must not exceed'])) {
    return directIpErrors.minTooHigh
  }
  if (match(raw, ['node_options must not contain empty values'])) {
    return directIpErrors.nodeEmpty
  }
  if (match(raw, ['node option at index'])) return directIpErrors.nodeInvalid
  if (match(raw, ['node_options must not exceed'])) return directIpErrors.tooManyNodes
  if (match(raw, ['node must be one of the configured node options'])) {
    return directIpErrors.nodeNotOption
  }
  if (match(raw, ['node must be 1 to 50 printable characters'])) {
    return directIpErrors.nodeInvalid
  }
  if (match(raw, ['only pending ip direct connection applications can be approved'])) {
    return directIpErrors.notPendingApprove
  }
  if (match(raw, ['only pending ip direct connection applications can be rejected'])) {
    return directIpErrors.notPendingReject
  }
  if (
    match(raw, [
      'only pending ip direct connection applications can be cancelled',
      'only pending ip direct connection applications can be changed',
    ])
  ) {
    return directIpErrors.notPending
  }
  if (match(raw, ['direct ip application not found'])) return directIpErrors.notFound
  if (match(raw, ['invalid ip direct connection application id'])) {
    return directIpErrors.invalidId
  }
  if (match(raw, ['invalid ip direct connection application status'])) {
    return directIpErrors.invalidStatus
  }
  if (
    match(raw, [
      'invalid ip direct connection application payload',
      'invalid ip direct connection approval payload',
      'invalid ip direct connection rejection payload',
    ])
  ) {
    return directIpErrors.invalidBody
  }
  if (match(raw, ['failed to load ip direct connection applications'])) {
    return directIpErrors.loadApplications
  }
  if (match(raw, ['failed to save ip direct connection config'])) {
    return directIpErrors.saveConfigFailed
  }
  if (
    match(raw, [
      'failed to approve ip direct connection application',
      'failed to reject ip direct connection application',
      'failed to process ip direct connection request',
    ])
  ) {
    return directIpErrors.actionFailed
  }
  if (match(raw, ['invalid invoice config payload'])) {
    return invoiceErrors.invalidConfigPayload
  }
  if (match(raw, ['min_amount_cents must not be negative'])) {
    return invoiceErrors.minNegative
  }
  if (match(raw, ['min_amount_cents must not exceed'])) {
    return invoiceErrors.minTooHigh
  }
  if (match(raw, ['kind code at index'])) {
    if (match(raw, ['is required'])) return invoiceErrors.codeRequired
    return invoiceErrors.codeInvalid
  }
  if (match(raw, ['kind name at index'])) {
    if (match(raw, ['is required'])) return invoiceErrors.nameRequired
    return invoiceErrors.nameTooLong
  }
  if (match(raw, ['tax_rate_bps at index'])) {
    return invoiceErrors.taxRateInvalid
  }
  if (match(raw, ['kinds must not exceed'])) return invoiceErrors.tooManyKinds
  if (match(raw, ['failed to save invoice config'])) {
    return invoiceErrors.saveConfigFailed
  }
  if (match(raw, ['failed to load invoice requests'])) {
    return invoiceErrors.loadRequests
  }
  if (match(raw, ['invoice_no is required'])) return invoiceErrors.invoiceNoRequired
  if (match(raw, ['invoice_no must not exceed 100 characters'])) {
    return invoiceErrors.invoiceNoTooLong
  }
  if (match(raw, ['only pending invoice requests can be issued'])) {
    return invoiceErrors.notPendingIssue
  }
  if (match(raw, ['only pending invoice requests can be rejected'])) {
    return invoiceErrors.notPendingReject
  }
  if (match(raw, ['only pending invoice requests can be changed'])) {
    return invoiceErrors.notPending
  }
  if (match(raw, ['invoice number already exists'])) {
    return invoiceErrors.invoiceNoExists
  }
  if (match(raw, ['invoice request not found'])) return invoiceErrors.notFound
  if (match(raw, ['invalid invoice request status'])) {
    return invoiceErrors.invalidStatus
  }
  if (match(raw, ['invalid invoice request id'])) return invoiceErrors.invalidId
  if (
    match(raw, [
      'invalid invoice issue payload',
      'invalid invoice rejection payload',
    ])
  ) {
    return invoiceErrors.invalidBody
  }
  if (
    match(raw, [
      'failed to issue invoice request',
      'failed to reject invoice request',
      'failed to process invoice request',
    ])
  ) {
    return invoiceErrors.actionFailed
  }
  if (match(raw, ['only pending applications can be approved'])) {
    return applicationErrors.notPendingApprove
  }
  if (match(raw, ['only pending applications can be rejected'])) {
    return applicationErrors.notPendingReject
  }
  if (match(raw, ['only pending applications can be changed'])) {
    return applicationErrors.notPending
  }
  if (match(raw, ['application not found'])) return applicationErrors.notFound
  if (
    match(raw, [
      'invalid application payload',
      'invalid application approval payload',
      'invalid application rejection payload',
    ])
  ) {
    return applicationErrors.invalidPayload
  }
  if (match(raw, ['invalid application id'])) return applicationErrors.invalidId
  if (match(raw, ['invalid application type'])) return applicationErrors.invalidType
  if (match(raw, ['invalid application status'])) return applicationErrors.invalidStatus
  if (match(raw, ['failed to load applications', 'failed to load application'])) {
    return applicationErrors.loadApplications
  }
  if (
    match(raw, [
      'failed to submit application',
      'failed to approve application',
      'failed to reject application',
      'failed to process application',
    ])
  ) {
    return applicationErrors.actionFailed
  }
  if (
    match(raw, [
      'notice content is required',
      'notice content cannot be empty',
      'content is required',
      'content cannot be empty',
    ])
  ) {
    return noticeErrors.contentRequired
  }
  if (
    match(raw, [
      'notice content is too long',
      'content is too long',
      'content exceeds',
      'content must not exceed',
      'content is longer than',
    ])
  ) {
    return noticeErrors.contentTooLong
  }
  if (match(raw, ['is_pinned is required'])) return errors.invalidBody
  if (match(raw, ['order number not provided', 'payment order number not provided'])) {
    return orderErrors.numberRequired
  }
  if (match(raw, ['top-up order does not exist'])) return orderErrors.notFound
  if (match(raw, ['order is not pending payment and cannot be completed'])) {
    return orderErrors.notPending
  }
  if (match(raw, ['invalid top-up quota', 'top-up quota exceeds the range'])) {
    return orderErrors.quotaInvalid
  }
  if (match(raw, ['top-up quota limit exceeded', 'wallet quota limit exceeded'])) {
    return orderErrors.quotaExceeded
  }
  if (match(raw, ['failed to search top-up records'])) return orderErrors.searchFailed
  if (match(raw, ['used redemption code cannot be modified or re-enabled'])) {
    return redemptionErrors.usedImmutable
  }
  if (match(raw, ['redemption code name length must be between'])) {
    return redemptionErrors.nameLength
  }
  if (
    match(raw, [
      'redemption code count must be greater than 0',
      'maximum 100 redemption codes can be generated at once',
    ])
  ) {
    return redemptionErrors.countInvalid
  }
  if (match(raw, ['redemption quota must be positive'])) return redemptionErrors.quotaInvalid
  if (match(raw, ['wallet quota exceeds'])) return redemptionErrors.quotaExceeded
  if (match(raw, ['expiration time cannot be earlier than current time'])) {
    return redemptionErrors.expiredInvalid
  }
  if (match(raw, ['failed to create redemption code'])) return redemptionErrors.createFailed
  if (
    match(raw, [
      'select between 1 and 1000 redemption codes',
      'redemption ids must be positive',
    ])
  ) {
    return redemptionErrors.batchInvalid
  }
  if (match(raw, ['invalid audit pagination'])) return auditErrors.paginationInvalid
  if (match(raw, ['invalid audit filters'])) return auditErrors.filtersInvalid
  if (match(raw, ['invalid audit time range'])) return auditErrors.timeRangeInvalid
  if (match(raw, ['invalid audit result'])) return auditErrors.resultInvalid
  if (match(raw, ['category name must not exceed 100 characters'])) {
    return ledgerErrors.nameTooLong
  }
  if (match(raw, ['category name is required'])) return ledgerErrors.nameRequired
  if (match(raw, ['category name already exists'])) return ledgerErrors.nameTaken
  if (match(raw, ['category is in use by ledger entries'])) return ledgerErrors.categoryInUse
  if (match(raw, ['invalid category id'])) return ledgerErrors.invalidCategory
  if (match(raw, ['category not found'])) return ledgerErrors.categoryNotFound
  if (match(raw, ['invalid entry id'])) return ledgerErrors.invalidEntry
  if (match(raw, ['amount must not be zero'])) return ledgerErrors.amountZero
  if (match(raw, ['amount must be between'])) return ledgerErrors.amountRange
  if (match(raw, ['occurred_at must be a positive unix timestamp'])) {
    return ledgerErrors.occurredAtInvalid
  }
  if (match(raw, ['note must not exceed 500 characters'])) return ledgerErrors.noteTooLong
  if (
    match(raw, ['invalid from timestamp', 'invalid to timestamp', 'invalid time range'])
  ) {
    return ledgerErrors.timeRangeInvalid
  }
  if (match(raw, ['entry not found'])) return ledgerErrors.entryNotFound
  if (
    match(raw, ['failed to load categories', 'failed to load entries', 'failed to load summary'])
  ) {
    return ledgerErrors.loadFailed
  }
  if (match(raw, ['failed to save category', 'failed to save entry'])) {
    return ledgerErrors.saveFailed
  }
  if (match(raw, ['failed to delete category', 'failed to delete entry'])) {
    return ledgerErrors.deleteFailed
  }
  if (match(raw, ['subscription plan title cannot be empty'])) {
    return subscriptionErrors.titleRequired
  }
  if (match(raw, ['price cannot be negative', 'price cannot exceed 9999'])) {
    return subscriptionErrors.priceInvalid
  }
  if (match(raw, ['purchase limit cannot be negative'])) {
    return subscriptionErrors.maxPurchaseInvalid
  }
  if (match(raw, ['total quota cannot be negative'])) {
    return subscriptionErrors.quotaInvalid
  }
  if (match(raw, ['upgrade group does not exist'])) {
    return subscriptionErrors.upgradeGroupInvalid
  }
  if (match(raw, ['downgrade group does not exist'])) {
    return subscriptionErrors.downgradeGroupInvalid
  }
  if (match(raw, ['custom reset cycle must be greater than 0 seconds'])) {
    return subscriptionErrors.resetCustomSecondsInvalid
  }
  if (match(raw, ['payment, redemption, subscription, and invitation'])) {
    return errors.complianceDisabled
  }
  if (match(raw, ['subscription plan is not enabled'])) {
    return subscriptionErrors.planDisabled
  }
  if (match(raw, ['purchase limit for this plan has been reached'])) {
    return subscriptionErrors.purchaseLimitReached
  }
  if (match(raw, ['invalid user id'])) return subscriptionErrors.invalidUser
  if (match(raw, ['this slug is already in use'])) return oauthErrors.slugTaken
  if (
    match(raw, [
      'this slug conflicts with a built-in oauth provider',
      'conflicts with a built-in provider',
    ])
  ) {
    return oauthErrors.slugConflict
  }
  if (match(raw, ['oauth provider not found'])) return oauthErrors.notFound
  if (match(raw, ['still has linked users', 'still has linked user'])) {
    return oauthErrors.hasBindings
  }
  if (match(raw, ['provider slug must contain only'])) return oauthErrors.slugInvalid
  if (match(raw, ['the telegram slug is reserved'])) return oauthErrors.slugReserved
  if (match(raw, ['access_policy must be valid json', 'access_policy is invalid'])) {
    return oauthErrors.accessPolicyInvalid
  }
  if (match(raw, ['enter the discovery url or issuer url first'])) {
    return oauthErrors.discoveryRequired
  }
  if (match(raw, ['invalid discovery url'])) return oauthErrors.discoveryInvalidUrl
  if (match(raw, ['failed to parse the discovery configuration'])) {
    return oauthErrors.discoveryParse
  }
  if (
    match(raw, [
      'failed to fetch the discovery configuration',
      'failed to create the discovery request',
    ])
  ) {
    return oauthErrors.discoveryFetch
  }
  if (match(raw, ['provider name is required', 'provider slug is required'])) {
    return errors.invalidBody
  }
  if (
    match(raw, [
      'client id is required',
      'authorization endpoint is required',
      'token endpoint is required',
      'user info endpoint is required',
    ])
  ) {
    return errors.invalidBody
  }
  if (match(raw, ['invalid request body', 'invalid request parameters', 'invalid parameters'])) {
    return errors.invalidBody
  }
  if (match(raw, ['capabilities must be'])) return errors.invalidBody
  if (match(raw, ['marketplace is not initialized'])) return errors.generic

  if (apiError) {
    if (apiError.status === 403) return errors.forbidden
    if (apiError.status === 404) return errors.notFound
    if (apiError.status === 409) return errors.conflict
    const mapped = copy.errors[apiError.code as keyof typeof copy.errors]
    if (mapped) return mapped
  }
  return errors.generic
}
