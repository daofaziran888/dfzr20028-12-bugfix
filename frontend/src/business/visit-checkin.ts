/**
 * 到访签到：从巡查记录用到访树位回执办理实际签到。
 *
 * 背景：旧路线把北坡停靠点按旧文字「朴树」保存，旧做法按同名取第一株，
 * 会把北坡错挂到同名的南坡。这里定下的规矩：
 * - 旧文字一律先「待核」，不默认取第一株同名树；
 * - 到访凭现场可验挂牌、生效定位或新领用的明确编号落到唯一那株树；
 * - 一份观察只覆盖一个停靠点，同名异株的影像不能互作依据；
 * - 重复重发同一停靠点不重复组成到访；
 * - 只有尚未确认的停靠项可以撤销，撤销后可由新领用重新核对；
 * - 明确编号的停靠点独立办理，不因旧文字待核而停摆。
 */
import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import {
  distanceM,
  findTreeByCode,
  findTreesBySpecies,
  isExplicitTreeCode,
  normalizeTreeCode,
  parseCoord,
  treeCodeOf,
  type GeoPoint,
} from './tree-ref'

/** 现场定位与档案坐标的最大允许偏差（米）。 */
export const LOCATION_TOLERANCE_M = 100

const RECEIPT_KEY = 'ancient-tree-patrol:visit-receipts'

export type ReceiptState = '待确认' | '已确认' | '已撤销'

/** 现场带回的到访依据。 */
export interface VisitEvidence {
  /** 现场挂牌上的树木编号（可验树牌）。 */
  signboardCode?: string
  /** 本次生效的定位结果。 */
  location?: GeoPoint | null
  /** 影像档案 id 列表，影像必须属于到访那株树。 */
  photoIds?: number[]
}

/** 到访树位回执：一次实际签到落在哪株树、凭的哪块挂牌、哪次定位。 */
export interface VisitReceipt {
  id: string
  routeId: number
  routeCode: string
  stopIndex: number
  /** 停靠点原始文字，旧值原样保留，供事后查看。 */
  stopValue: string
  treeCode: string
  patrolId: number | null
  signboardCode: string
  location: GeoPoint | null
  locationSource: '现场定位' | '档案坐标'
  photoIds: number[]
  source: '旧值停靠' | '新领用' | '明确编号'
  state: ReceiptState
  createdAt: string
  confirmedAt: string | null
  revokedAt: string | null
  /** 撤销后由哪张回执接替。 */
  supersededBy: string | null
}

export interface RouteStopView {
  stopIndex: number
  /** 停靠点原始文字，旧文字原样显示。 */
  stopValue: string
  kind: '明确编号' | '旧文字'
  state: '已定位' | '待核' | '已到访'
  /** 有明确依据时才填；待核的旧文字为 null，绝不取第一株同名树。 */
  treeCode: string | null
  /** 旧文字待核时的同名候选。 */
  candidates: string[]
  receipt: VisitReceipt | null
  detail: string
}

interface RouteStop {
  index: number
  value: string
}

// ---------- 回执存取 ----------

function loadReceipts(): VisitReceipt[] {
  try {
    const raw = localStorage.getItem(RECEIPT_KEY)
    return raw ? (JSON.parse(raw) as VisitReceipt[]) : []
  } catch {
    return []
  }
}

function persistReceipts(receipts: VisitReceipt[]): void {
  localStorage.setItem(RECEIPT_KEY, JSON.stringify(receipts))
}

/** 清空全部回执（重置/测试用）。 */
export function clearVisitReceipts(): void {
  localStorage.removeItem(RECEIPT_KEY)
}

/** 按 id 查看一张回执。 */
export function getVisitReceipt(receiptId: string): VisitReceipt | undefined {
  return loadReceipts().find((receipt) => receipt.id === receiptId)
}

/** 查看一条路线的全部回执，含已撤销的旧依据。 */
export function getStopReceipts(route: string | number): VisitReceipt[] {
  const found = findRoute(route)
  if (!found) return []
  return loadReceipts()
    .filter((receipt) => receipt.routeId === Number(found.id))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

// ---------- 路线与停靠点 ----------

function findRoute(ref: string | number): EntryRow | undefined {
  const text = String(ref).trim()
  return (
    listRows('route').find((row) => String(row['路线编号']) === text) ??
    listRows('route').find((row) => Number(row.id) === Number(text))
  )
}

function routeStops(route: EntryRow): RouteStop[] {
  return String(route['途经树木'] ?? '')
    .split(/[,，]/)
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value, index) => ({ index, value }))
}

function selectStop(
  stops: RouteStop[],
  input: { stopIndex?: number; stopValue?: string },
): { stop: RouteStop } | { error: string } {
  if (input.stopIndex !== undefined && input.stopIndex !== null) {
    const stop = stops[input.stopIndex]
    if (!stop) return { error: `路线没有第 ${input.stopIndex + 1} 个停靠点` }
    if (input.stopValue?.trim() && stop.value !== input.stopValue.trim()) {
      return { error: `第 ${input.stopIndex + 1} 个停靠点是「${stop.value}」，与「${input.stopValue}」不符` }
    }
    return { stop }
  }
  if (input.stopValue?.trim()) {
    const matches = stops.filter((stop) => stop.value === input.stopValue!.trim())
    if (matches.length === 0) return { error: `路线没有停靠点「${input.stopValue}」` }
    if (matches.length > 1) {
      return {
        error: `「${input.stopValue}」在路线里出现 ${matches.length} 次，请按停靠点序号分别办理，一份观察不能凭空覆盖两株树`,
      }
    }
    return { stop: matches[0] }
  }
  return { error: '请指定停靠点序号或停靠点文字' }
}

// ---------- 证据校验 ----------

/** 标识牌档案里这株树有可验（未撤回）的挂牌。 */
function findUsableSignboard(treeCode: string): EntryRow | undefined {
  return listRows('signboard').find(
    (row) =>
      normalizeTreeCode(String(row['树木编号'] ?? '')) === treeCode &&
      String(row.status) !== '已撤回',
  )
}

/** 现场定位必须落在到访树木登记位置附近，偏差超限返回原因。 */
function locationMismatch(tree: EntryRow, location: GeoPoint): string | null {
  const coord = parseCoord(tree['位置坐标'])
  if (!coord) return null
  const distance = distanceM(coord, location)
  if (distance <= LOCATION_TOLERANCE_M) return null
  return `定位与 ${treeCodeOf(tree)} 登记位置偏差 ${Math.round(distance)} 米，超过 ${LOCATION_TOLERANCE_M} 米上限，不能把到访挂到这株树`
}

interface Resolution {
  ok: boolean
  treeCode: string | null
  /** 校验过的挂牌编号，无则空串。 */
  signboardCode: string
  candidates: string[]
  reason: string
}

/**
 * 把停靠点落到唯一那株树。
 * 明确编号直接落；旧文字必须凭新领用编号或可验挂牌，且全部证据互相印证。
 */
function resolveStop(
  stopValue: string,
  claimCode: string | undefined,
  evidence: VisitEvidence,
): Resolution {
  const fail = (reason: string, candidates: string[] = []): Resolution => ({
    ok: false,
    treeCode: null,
    signboardCode: '',
    candidates,
    reason,
  })

  let signboard: string | null = null
  if (evidence.signboardCode?.trim()) {
    signboard = normalizeTreeCode(evidence.signboardCode)
    if (!signboard) return fail(`挂牌编号「${evidence.signboardCode}」无法识别`)
  }

  let treeCode: string
  let candidates: string[] = []
  if (isExplicitTreeCode(stopValue)) {
    const tree = findTreeByCode(stopValue)
    if (!tree) return fail(`编号「${stopValue}」没有对应古树档案`)
    treeCode = treeCodeOf(tree)
    if (claimCode && claimCode !== treeCode) {
      return fail(`新领用编号 ${claimCode} 与停靠点明确编号 ${treeCode} 不一致`)
    }
  } else {
    candidates = findTreesBySpecies(stopValue).map(treeCodeOf)
    if (candidates.length === 0) return fail(`档案里没有树种「${stopValue}」的同名树`)
    const wanted = claimCode ?? signboard
    if (!wanted) {
      return fail(
        `「${stopValue}」是同名旧文字（候选 ${candidates.join('、')}），须凭可验挂牌或新领用编号定位，不默认取第一株`,
        candidates,
      )
    }
    if (!candidates.includes(wanted)) {
      return fail(
        `${wanted} 不在「${stopValue}」同名候选（${candidates.join('、')}）内，不能据此到访`,
        candidates,
      )
    }
    treeCode = wanted
    if (claimCode && signboard && claimCode !== signboard) {
      return fail(`挂牌 ${signboard} 与新领用编号 ${claimCode} 不符`, candidates)
    }
  }

  if (signboard) {
    if (signboard !== treeCode) return fail(`挂牌 ${signboard} 与到访树木 ${treeCode} 不符`, candidates)
    if (!findUsableSignboard(signboard)) return fail(`「${signboard}」没有可验的挂牌记录`, candidates)
  }
  if (evidence.location) {
    const tree = findTreeByCode(treeCode)
    const mismatch = tree ? locationMismatch(tree, evidence.location) : null
    if (mismatch) return fail(mismatch, candidates)
  }
  return { ok: true, treeCode, signboardCode: signboard ?? '', candidates, reason: '' }
}

// ---------- 巡查记录关联 ----------

function findPatrolForRoute(routeCode: string): number | null {
  const rows = listRows('patrol').filter(
    (row) => String(row['路线编号']) === routeCode && String(row.status) !== '已撤回',
  )
  return rows.length ? Number(rows[rows.length - 1].id) : null
}

/** 把回执的到访树位写回巡查记录：树木、挂牌、生效定位、回执号。 */
function linkPatrolToReceipt(patrolId: number | null, receipt: VisitReceipt): void {
  if (patrolId === null || patrolId === undefined) return
  const rows = listRows('patrol')
  const index = rows.findIndex((row) => Number(row.id) === Number(patrolId))
  if (index < 0) return
  const next = [...rows]
  next[index] = {
    ...next[index],
    到访停靠: receipt.stopValue,
    到访树木: receipt.treeCode,
    到访挂牌: receipt.signboardCode,
    到访定位: receipt.location
      ? `${receipt.location.lat.toFixed(5)},${receipt.location.lon.toFixed(5)}`
      : '',
    到访回执: receipt.id,
  }
  saveRows('patrol', next)
}

/** 回执撤销后，摘掉巡查记录上的到访关联。 */
function unlinkPatrolFromReceipt(receipt: VisitReceipt): void {
  const rows = listRows('patrol')
  let changed = false
  const next = rows.map((row) => {
    if (String(row['到访回执'] ?? '') !== receipt.id) return row
    changed = true
    const cleaned = { ...row }
    delete cleaned['到访停靠']
    delete cleaned['到访树木']
    delete cleaned['到访挂牌']
    delete cleaned['到访定位']
    delete cleaned['到访回执']
    return cleaned
  })
  if (changed) saveRows('patrol', next)
}

// ---------- 路线列表 ----------

/** 路线列表用的停靠点视图：旧文字不首株错挂，只按生效回执或明确编号落树。 */
export function listRouteStops(route: string | number): RouteStopView[] {
  const found = findRoute(route)
  if (!found) throw new Error(`路线 ${route} 不存在`)
  const active = loadReceipts().filter(
    (receipt) => receipt.routeId === Number(found.id) && receipt.state !== '已撤销',
  )
  return routeStops(found).map((stop) => {
    const kind = isExplicitTreeCode(stop.value) ? ('明确编号' as const) : ('旧文字' as const)
    const receipt = active.find((item) => item.stopIndex === stop.index) ?? null
    if (receipt) {
      return {
        stopIndex: stop.index,
        stopValue: stop.value,
        kind,
        state: '已到访',
        treeCode: receipt.treeCode,
        candidates: [],
        receipt,
        detail: `到访已落在 ${receipt.treeCode}（${receipt.source}，${receipt.state}）`,
      }
    }
    if (kind === '明确编号') {
      const tree = findTreeByCode(stop.value)
      return tree
        ? {
            stopIndex: stop.index,
            stopValue: stop.value,
            kind,
            state: '已定位',
            treeCode: treeCodeOf(tree),
            candidates: [],
            receipt: null,
            detail: `明确编号 ${treeCodeOf(tree)}`,
          }
        : {
            stopIndex: stop.index,
            stopValue: stop.value,
            kind,
            state: '待核',
            treeCode: null,
            candidates: [],
            receipt: null,
            detail: `编号「${stop.value}」没有对应古树档案`,
          }
    }
    const candidates = findTreesBySpecies(stop.value).map(treeCodeOf)
    return {
      stopIndex: stop.index,
      stopValue: stop.value,
      kind,
      state: '待核',
      treeCode: null,
      candidates,
      receipt: null,
      detail: `旧文字「${stop.value}」有 ${candidates.length} 株同名候选，凭挂牌或新领用编号核实，不默认取第一株`,
    }
  })
}

// ---------- 到访办理 ----------

export interface CheckinInput {
  /** 路线编号或档案 id。 */
  route: string | number
  /** 停靠点序号（从 0 起）；同一文字出现多次时必须用序号区分。 */
  stopIndex?: number
  /** 停靠点文字，如「朴树」。 */
  stopValue?: string
  /** 从哪条巡查记录发起；缺省取该路线最新一条未撤回记录。 */
  patrolId?: number
  /** 新领用的明确编号（接班人持明确二号进入原任务）。 */
  claimCode?: string
  evidence?: VisitEvidence
}

export interface CheckinResult {
  ok: boolean
  message: string
  receipt?: VisitReceipt
  /** 重复重发同一停靠点时命中已生效回执，不重复组成到访。 */
  duplicated?: boolean
}

/** 办理实际签到：把一次到访落到唯一那株树，并写回巡查记录。 */
export function checkinVisit(input: CheckinInput): CheckinResult {
  const route = findRoute(input.route)
  if (!route) return { ok: false, message: `路线 ${input.route} 不存在` }
  const routeCode = String(route['路线编号'])
  const selected = selectStop(routeStops(route), input)
  if ('error' in selected) return { ok: false, message: selected.error }
  const stop = selected.stop

  const evidence = input.evidence ?? {}
  let claimCode: string | undefined
  if (input.claimCode?.trim()) {
    const normalized = normalizeTreeCode(input.claimCode)
    if (!normalized) return { ok: false, message: `新领用编号「${input.claimCode}」无法识别` }
    claimCode = normalized
  }

  const resolution = resolveStop(stop.value, claimCode, evidence)
  if (!resolution.ok || !resolution.treeCode) return { ok: false, message: resolution.reason }
  const treeCode = resolution.treeCode

  const receipts = loadReceipts()
  const routeId = Number(route.id)
  const active = receipts.find(
    (receipt) => receipt.routeId === routeId && receipt.stopIndex === stop.index && receipt.state !== '已撤销',
  )
  if (active) {
    if (active.treeCode === treeCode) {
      return {
        ok: true,
        duplicated: true,
        receipt: active,
        message: `该停靠点已有生效到访回执 ${active.id}（指向 ${active.treeCode}），重复重发不重复组成到访`,
      }
    }
    return {
      ok: false,
      message: `该停靠点已存在指向 ${active.treeCode} 的生效回执 ${active.id}，与本次 ${treeCode} 冲突；如需改办请先撤销旧回执`,
    }
  }

  // 影像依据：同名异株（如南坡）的照片不能支持本次到访。
  for (const photoId of evidence.photoIds ?? []) {
    const photo = listRows('photo').find((row) => Number(row.id) === Number(photoId))
    if (!photo) return { ok: false, message: `影像 ${photoId} 不存在` }
    const photoTree = String(photo['树木编号'] ?? '')
    if (normalizeTreeCode(photoTree) !== treeCode) {
      return {
        ok: false,
        message: `影像 ${photoId} 属于 ${photoTree}，同名异株的影像不能作为 ${treeCode} 此次到访的依据`,
      }
    }
  }

  // 接班人持明确编号进入原任务时，沿用此前撤销回执上的挂牌。
  const lastRevoked = [...receipts]
    .reverse()
    .find(
      (receipt) =>
        receipt.routeId === routeId && receipt.stopIndex === stop.index && receipt.state === '已撤销',
    )
  let signboardCode = resolution.signboardCode
  if (!signboardCode && lastRevoked && lastRevoked.signboardCode === treeCode) {
    signboardCode = lastRevoked.signboardCode
  }

  // 一份观察只覆盖一个停靠点：同一块挂牌不能在同一路线支撑第二张生效回执。
  if (signboardCode) {
    const clash = receipts.find(
      (receipt) =>
        receipt.routeId === routeId &&
        receipt.state !== '已撤销' &&
        receipt.stopIndex !== stop.index &&
        receipt.signboardCode === signboardCode,
    )
    if (clash) {
      return {
        ok: false,
        message: `挂牌 ${signboardCode} 已支撑本路线另一停靠点的回执 ${clash.id}，一份观察不能凭空覆盖两株树`,
      }
    }
  }

  const tree = findTreeByCode(treeCode)
  const patrolId = input.patrolId ?? findPatrolForRoute(routeCode)
  const receipt: VisitReceipt = {
    id: `VR-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    routeId,
    routeCode,
    stopIndex: stop.index,
    stopValue: stop.value,
    treeCode,
    patrolId,
    signboardCode,
    location: evidence.location ?? (tree ? parseCoord(tree['位置坐标']) : null),
    locationSource: evidence.location ? '现场定位' : '档案坐标',
    photoIds: [...(evidence.photoIds ?? [])],
    source: claimCode ? '新领用' : isExplicitTreeCode(stop.value) ? '明确编号' : '旧值停靠',
    state: '待确认',
    createdAt: new Date().toISOString(),
    confirmedAt: null,
    revokedAt: null,
    supersededBy: null,
  }
  const next = [...receipts, receipt]
  if (lastRevoked && !lastRevoked.supersededBy) {
    const index = next.findIndex((item) => item.id === lastRevoked.id)
    next[index] = { ...next[index], supersededBy: receipt.id }
  }
  persistReceipts(next)
  linkPatrolToReceipt(patrolId, receipt)
  return {
    ok: true,
    receipt,
    message: `到访已登记：${stop.value} → ${treeCode}（${receipt.source}），回执 ${receipt.id}`,
  }
}

/**
 * 验证原旧值能不能接这次到访：旧文字凭现有证据能落到唯一那株树，
 * 原巡查员可持路段与挂牌记录继续确认；落不了则必须由新领用确认。
 */
export function assessLegacyVisit(input: {
  route: string | number
  stopIndex?: number
  stopValue?: string
  evidence?: VisitEvidence
}): {
  verdict: '旧值可接' | '须新领用'
  treeCode: string | null
  candidates: string[]
  reason: string
} {
  const route = findRoute(input.route)
  if (!route) {
    return { verdict: '须新领用', treeCode: null, candidates: [], reason: `路线 ${input.route} 不存在` }
  }
  const selected = selectStop(routeStops(route), input)
  if ('error' in selected) {
    return { verdict: '须新领用', treeCode: null, candidates: [], reason: selected.error }
  }
  const stop = selected.stop
  if (isExplicitTreeCode(stop.value)) {
    const tree = findTreeByCode(stop.value)
    return tree
      ? {
          verdict: '旧值可接',
          treeCode: treeCodeOf(tree),
          candidates: [],
          reason: '停靠点本身是明确编号，可直接办理',
        }
      : {
          verdict: '须新领用',
          treeCode: null,
          candidates: [],
          reason: `编号「${stop.value}」没有对应古树档案`,
        }
  }
  const resolution = resolveStop(stop.value, undefined, input.evidence ?? {})
  if (resolution.ok && resolution.treeCode) {
    return {
      verdict: '旧值可接',
      treeCode: resolution.treeCode,
      candidates: resolution.candidates,
      reason: `凭可验挂牌与生效定位，旧文字「${stop.value}」可落到 ${resolution.treeCode}，原旧值能接这次到访`,
    }
  }
  return {
    verdict: '须新领用',
    treeCode: null,
    candidates: resolution.candidates,
    reason: `${resolution.reason}；须由新领用的明确编号确认`,
  }
}

/** 确认到访：须持有可验挂牌记录与生效定位，确认后写回巡查记录。 */
export function confirmVisit(
  receiptId: string,
  extras: { signboardCode?: string; location?: GeoPoint } = {},
): { ok: boolean; message: string; receipt?: VisitReceipt } {
  const receipts = loadReceipts()
  const index = receipts.findIndex((receipt) => receipt.id === receiptId)
  if (index < 0) return { ok: false, message: `回执 ${receiptId} 不存在` }
  const receipt = receipts[index]
  if (receipt.state === '已确认') return { ok: false, message: `回执 ${receiptId} 已确认，无需重复确认` }
  if (receipt.state === '已撤销') return { ok: false, message: `回执 ${receiptId} 已撤销，不能确认` }

  let signboardCode = receipt.signboardCode
  let location = receipt.location
  let locationSource = receipt.locationSource
  if (extras.signboardCode?.trim()) {
    const code = normalizeTreeCode(extras.signboardCode)
    if (!code) return { ok: false, message: `挂牌编号「${extras.signboardCode}」无法识别` }
    if (code !== receipt.treeCode) {
      return { ok: false, message: `挂牌 ${code} 与到访树木 ${receipt.treeCode} 不符` }
    }
    signboardCode = code
  }
  if (extras.location) {
    const tree = findTreeByCode(receipt.treeCode)
    const mismatch = tree ? locationMismatch(tree, extras.location) : null
    if (mismatch) return { ok: false, message: mismatch }
    location = extras.location
    locationSource = '现场定位'
  }
  if (!signboardCode) {
    return { ok: false, message: '缺少可验挂牌记录，不能确认到访；请持挂牌记录办理或由新领用重新核对' }
  }
  if (!findUsableSignboard(signboardCode)) {
    return { ok: false, message: `「${signboardCode}」没有可验的挂牌记录，不能确认` }
  }
  if (!location) return { ok: false, message: '缺少生效定位结果，不能确认到访' }

  const confirmed: VisitReceipt = {
    ...receipt,
    signboardCode,
    location,
    locationSource,
    state: '已确认',
    confirmedAt: new Date().toISOString(),
  }
  const next = [...receipts]
  next[index] = confirmed
  persistReceipts(next)
  linkPatrolToReceipt(confirmed.patrolId, confirmed)
  return {
    ok: true,
    receipt: confirmed,
    message: `到访已确认：${confirmed.stopValue} → ${confirmed.treeCode}`,
  }
}

/** 撤销尚未签的停靠项；已确认的到访不能撤销。 */
export function revokeVisit(receiptId: string): {
  ok: boolean
  message: string
  receipt?: VisitReceipt
} {
  const receipts = loadReceipts()
  const index = receipts.findIndex((receipt) => receipt.id === receiptId)
  if (index < 0) return { ok: false, message: `回执 ${receiptId} 不存在` }
  const receipt = receipts[index]
  if (receipt.state === '已撤销') return { ok: false, message: `回执 ${receiptId} 已是撤销状态` }
  if (receipt.state === '已确认') {
    return { ok: false, message: `回执 ${receiptId} 已确认，不能撤销；只有尚未签的停靠项可以撤销` }
  }
  const revoked: VisitReceipt = { ...receipt, state: '已撤销', revokedAt: new Date().toISOString() }
  const next = [...receipts]
  next[index] = revoked
  persistReceipts(next)
  unlinkPatrolFromReceipt(revoked)
  return { ok: true, receipt: revoked, message: `回执 ${receiptId} 已撤销，可由新领用重新核对` }
}
