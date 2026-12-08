/** 巡查路线覆盖树木数自动汇总。 */
import { listRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import { findTreeByCode } from './tree-ref'
import { listRouteStops } from './visit-checkin'

interface RouteCoverage {
  routeId: number
  routeName: string
  routeCode: string
  treeCodes: string[]
  treeCount: number
  treeDetails: Array<{
    /** 停靠点原始文字，旧文字原样保留。 */
    code: string
    /** 已定位 / 待核 / 已到访。 */
    state: string
    /** 实际落到的树；旧文字待核时为 null，不取第一株同名树。 */
    treeCode: string | null
    species: string
    age: string
    unit: string
    /** 旧文字待核时的同名候选。 */
    candidates: string[]
  }>
}

/** 统计路线的树木覆盖情况 */
export function getRouteCoverage(routeId: number): RouteCoverage {
  const route = listRows('route').find((r: EntryRow) => Number(r.id) === routeId)
  if (!route) throw new Error(`路线${routeId}不存在`)

  const stops = listRouteStops(routeId)
  const treeDetails = stops.map((stop) => {
    const tree = stop.treeCode ? findTreeByCode(stop.treeCode) : undefined
    return {
      code: stop.stopValue,
      state: stop.state,
      treeCode: stop.treeCode,
      species: tree ? String(tree['树种']) : stop.kind === '旧文字' ? stop.stopValue : '未知',
      age: tree ? String(tree['树龄']) : stop.kind === '旧文字' ? '待核' : '未知',
      unit: tree ? String(tree['管护单位']) : stop.kind === '旧文字' ? '待核' : '未知',
      candidates: stop.candidates,
    }
  })

  return {
    routeId,
    routeName: String(route['路线名称']),
    routeCode: String(route['路线编号']),
    treeCodes: stops.map((stop) => stop.stopValue),
    treeCount: stops.length,
    treeDetails,
  }
}
