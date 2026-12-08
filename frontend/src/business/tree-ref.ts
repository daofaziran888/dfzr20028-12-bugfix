/** 树木编号与位置坐标的共享解析工具。 */
import { listRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'

export const TREE_CODE_PREFIX = 'TREE-'

/** 古树档案的对外编号：TREE-001 这种三段式，按档案 id 推导。 */
export function treeCodeOf(tree: EntryRow): string {
  return `${TREE_CODE_PREFIX}${String(Number(tree.id)).padStart(3, '0')}`
}

/** 把「TREE-002」「TREE-2」「2」统一成「TREE-002」；认不出来返回 null。 */
export function normalizeTreeCode(text: string): string | null {
  const trimmed = text.trim()
  const prefixed = trimmed.match(/^TREE-0*(\d+)$/i)
  if (prefixed) return `${TREE_CODE_PREFIX}${prefixed[1].padStart(3, '0')}`
  if (/^\d+$/.test(trimmed)) return `${TREE_CODE_PREFIX}${trimmed.padStart(3, '0')}`
  return null
}

/** 判断停靠点文字是不是明确的树木编号（而不是「朴树」这类旧文字）。 */
export function isExplicitTreeCode(text: string): boolean {
  return normalizeTreeCode(text) !== null
}

/** 按编号找到唯一那株树；找不到返回 undefined。 */
export function findTreeByCode(code: string): EntryRow | undefined {
  const normalized = normalizeTreeCode(code)
  if (!normalized) return undefined
  const id = Number(normalized.slice(TREE_CODE_PREFIX.length))
  return listRows('tree').find((row) => Number(row.id) === id)
}

/** 同名（同树种）的全部候选，按档案顺序返回，不替用户挑第一株。 */
export function findTreesBySpecies(species: string): EntryRow[] {
  const name = species.trim()
  if (!name) return []
  return listRows('tree').filter((row) => String(row['树种']) === name)
}

export interface GeoPoint {
  lat: number
  lon: number
}

/** 解析档案里的「位置坐标」（"39.9042,116.4074"）。 */
export function parseCoord(text: unknown): GeoPoint | null {
  const matched = String(text ?? '')
    .trim()
    .match(/^(-?\d+(?:\.\d+)?)\s*[,，]\s*(-?\d+(?:\.\d+)?)$/)
  if (!matched) return null
  const lat = Number(matched[1])
  const lon = Number(matched[2])
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
  return { lat, lon }
}

/** 两点球面距离（米）。 */
export function distanceM(a: GeoPoint, b: GeoPoint): number {
  const radius = 6371000
  const rad = (deg: number) => (deg * Math.PI) / 180
  const dLat = rad(b.lat - a.lat)
  const dLon = rad(b.lon - a.lon)
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2
  return 2 * radius * Math.asin(Math.sqrt(h))
}
