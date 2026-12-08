/**
 * R8 北坡停靠点场景：旧文字「朴树」错挂同名南坡的修复验证。
 *
 * 数据布置：南坡朴树 TREE-001 在档案里排第一（旧做法会错取它），
 * 北坡朴树是二号树 TREE-002；R8 的北坡停靠按旧文字「朴树」保存，
 * 另带一个明确编号停靠点 TREE-003；R9 是南坡的独立路线。
 */
import { beforeEach, describe, expect, it } from 'vitest'

import {
  assessLegacyVisit,
  checkinVisit,
  clearVisitReceipts,
  confirmVisit,
  getRouteCoverage,
  getStopReceipts,
  listRouteStops,
  revokeVisit,
} from '@/business'
import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'

const NORTH = { lat: 39.96, lon: 116.31 }
const NORTH_AGAIN = { lat: 39.96005, lon: 116.31004 }
const SOUTH = { lat: 39.95, lon: 116.3 }
const HILLSIDE = { lat: 39.97, lon: 116.32 }

function row(id: number, fields: Record<string, string | number | boolean>): EntryRow {
  return { id, status: '已确认', pending: false, abnormal: false, ...fields }
}

beforeEach(() => {
  saveRows('tree', [
    row(1, { 树种: '朴树', 树龄: '300', 位置坐标: '39.9500,116.3000', 管护单位: '南坡管护站' }),
    row(2, { 树种: '朴树', 树龄: '320', 位置坐标: '39.9600,116.3100', 管护单位: '北坡管护站' }),
    row(3, { 树种: '银杏', 树龄: '500', 位置坐标: '39.9700,116.3200', 管护单位: '山腰管护站' }),
  ])
  saveRows('route', [
    row(8, {
      路线编号: 'R8',
      路线名称: '八号山道巡查线',
      途经树木: '朴树,TREE-003',
      负责人: '老王',
      备注: '北坡停靠为旧文字保存',
    }),
    row(9, { 路线编号: 'R9', 路线名称: '南坡独立线', 途经树木: '朴树', 负责人: '老李' }),
    row(10, { 路线编号: 'R10', 路线名称: '双朴树复核线', 途经树木: '朴树,朴树', 负责人: '老赵' }),
  ])
  saveRows('signboard', [
    row(11, { 树木编号: 'TREE-002', 牌面内容: '朴树 二号 北坡', 牌面状态: '完好' }),
    row(12, { 树木编号: 'TREE-001', 牌面内容: '朴树 一号 南坡', 牌面状态: '完好' }),
    row(13, { 树木编号: 'TREE-003', 牌面内容: '银杏 山腰', 牌面状态: '完好' }),
  ])
  saveRows('photo', [
    row(21, { 树木编号: 'TREE-001', 影像类型: '全景照', 文件路径: 'photos/south.jpg' }),
    row(22, { 树木编号: 'TREE-002', 影像类型: '全景照', 文件路径: 'photos/north.jpg' }),
  ])
  saveRows('patrol', [
    {
      ...row(81, {
        路线编号: 'R8',
        巡查日期: '2026-12-01',
        巡查员: '老王',
        巡查发现: '北坡朴树到访',
      }),
      status: '待确认',
      pending: true,
    },
  ])
  clearVisitReceipts()
})

describe('路线列表：旧文字不首株错挂', () => {
  it('北坡停靠点显示待核而不是南坡，明确编号正常解析', () => {
    const stops = listRouteStops('R8')
    expect(stops).toHaveLength(2)

    const north = stops[0]
    expect(north.stopValue).toBe('朴树')
    expect(north.kind).toBe('旧文字')
    expect(north.state).toBe('待核')
    expect(north.treeCode).toBeNull()
    expect(north.candidates).toEqual(['TREE-001', 'TREE-002'])

    const explicit = stops[1]
    expect(explicit.kind).toBe('明确编号')
    expect(explicit.state).toBe('已定位')
    expect(explicit.treeCode).toBe('TREE-003')
  })

  it('路线覆盖汇总不再把北坡停靠点显示成南坡', () => {
    const coverage = getRouteCoverage(8)
    expect(coverage.treeCount).toBe(2)

    const north = coverage.treeDetails[0]
    expect(north.code).toBe('朴树')
    expect(north.state).toBe('待核')
    expect(north.treeCode).toBeNull()
    expect(north.unit).toBe('待核')
    expect(north.unit).not.toBe('南坡管护站')
    expect(north.candidates).toEqual(['TREE-001', 'TREE-002'])

    const explicit = coverage.treeDetails[1]
    expect(explicit.treeCode).toBe('TREE-003')
    expect(explicit.unit).toBe('山腰管护站')
  })
})

describe('旧值能否接北坡这次到访', () => {
  it('凭可验挂牌与生效定位，原旧值能接北坡到访', () => {
    const verdict = assessLegacyVisit({
      route: 'R8',
      stopIndex: 0,
      evidence: { signboardCode: 'TREE-002', location: NORTH },
    })
    expect(verdict.verdict).toBe('旧值可接')
    expect(verdict.treeCode).toBe('TREE-002')
  })

  it('没有任何证据的旧文字必须由新领用确认', () => {
    const verdict = assessLegacyVisit({ route: 'R8', stopIndex: 0 })
    expect(verdict.verdict).toBe('须新领用')
    expect(verdict.treeCode).toBeNull()
    expect(verdict.candidates).toEqual(['TREE-001', 'TREE-002'])

    const checkin = checkinVisit({ route: 'R8', stopIndex: 0, patrolId: 81 })
    expect(checkin.ok).toBe(false)
  })

  it('原巡查员持挂牌记录继续确认北坡这一轮', () => {
    const checkin = checkinVisit({
      route: 'R8',
      stopIndex: 0,
      patrolId: 81,
      evidence: { signboardCode: 'TREE-002', location: NORTH },
    })
    expect(checkin.ok).toBe(true)
    expect(checkin.receipt?.treeCode).toBe('TREE-002')
    expect(checkin.receipt?.source).toBe('旧值停靠')
    expect(checkin.receipt?.state).toBe('待确认')

    const confirm = confirmVisit(checkin.receipt!.id)
    expect(confirm.ok).toBe(true)
    expect(confirm.receipt?.state).toBe('已确认')

    const patrol = listRows('patrol').find((r) => Number(r.id) === 81)!
    expect(patrol['到访树木']).toBe('TREE-002')
    expect(patrol['到访挂牌']).toBe('TREE-002')
    expect(patrol['到访回执']).toBe(checkin.receipt!.id)
  })

  it('定位偏到南坡时不能把到访挂到北坡', () => {
    const checkin = checkinVisit({
      route: 'R8',
      stopIndex: 0,
      patrolId: 81,
      evidence: { signboardCode: 'TREE-002', location: SOUTH },
    })
    expect(checkin.ok).toBe(false)
    expect(checkin.message).toContain('偏差')
  })
})

describe('到访证据边界', () => {
  it('同名南坡的照片不能支持北坡到访', () => {
    const rejected = checkinVisit({
      route: 'R8',
      stopIndex: 0,
      patrolId: 81,
      evidence: { signboardCode: 'TREE-002', location: NORTH, photoIds: [21] },
    })
    expect(rejected.ok).toBe(false)
    expect(rejected.message).toContain('同名异株')

    const accepted = checkinVisit({
      route: 'R8',
      stopIndex: 0,
      patrolId: 81,
      evidence: { signboardCode: 'TREE-002', location: NORTH, photoIds: [22] },
    })
    expect(accepted.ok).toBe(true)
    expect(accepted.receipt?.photoIds).toEqual([22])
  })

  it('重复重发 R8 旧停靠点不能组出两次北坡访问', () => {
    const evidence = { signboardCode: 'TREE-002', location: NORTH }
    const first = checkinVisit({ route: 'R8', stopIndex: 0, patrolId: 81, evidence })
    const second = checkinVisit({ route: 'R8', stopIndex: 0, patrolId: 81, evidence })
    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    expect(second.duplicated).toBe(true)
    expect(second.receipt?.id).toBe(first.receipt?.id)

    const active = getStopReceipts('R8').filter((r) => r.state !== '已撤销')
    expect(active).toHaveLength(1)
  })

  it('生效回执与不同树冲突时须先撤销旧回执', () => {
    const north = checkinVisit({
      route: 'R8',
      stopIndex: 0,
      patrolId: 81,
      evidence: { signboardCode: 'TREE-002', location: NORTH },
    })
    expect(north.ok).toBe(true)

    const conflict = checkinVisit({
      route: 'R8',
      stopIndex: 0,
      patrolId: 81,
      evidence: { signboardCode: 'TREE-001', location: SOUTH },
    })
    expect(conflict.ok).toBe(false)
    expect(conflict.message).toContain('冲突')
  })

  it('一份观察不能凭空覆盖两株树', () => {
    const first = checkinVisit({
      route: 'R10',
      stopIndex: 0,
      evidence: { signboardCode: 'TREE-002', location: NORTH },
    })
    expect(first.ok).toBe(true)

    // 同一挂牌不能再支撑第二个停靠点
    const reused = checkinVisit({
      route: 'R10',
      stopIndex: 1,
      evidence: { signboardCode: 'TREE-002', location: NORTH },
    })
    expect(reused.ok).toBe(false)
    expect(reused.message).toContain('一份观察')

    // 第二个停靠点凭自己的观察到访，互不影响
    const second = checkinVisit({
      route: 'R10',
      stopIndex: 1,
      evidence: { signboardCode: 'TREE-001', location: SOUTH },
    })
    expect(second.ok).toBe(true)
    expect(second.receipt?.treeCode).toBe('TREE-001')

    // 同一文字出现两次时必须按序号办理
    const ambiguous = checkinVisit({
      route: 'R10',
      stopValue: '朴树',
      evidence: { signboardCode: 'TREE-001', location: SOUTH },
    })
    expect(ambiguous.ok).toBe(false)
    expect(ambiguous.message).toContain('序号')
  })
})

describe('各停靠点独立办理', () => {
  it('明确编号的停靠点不因朴树待核停止办理', () => {
    expect(listRouteStops('R8')[0].state).toBe('待核')

    const checkin = checkinVisit({
      route: 'R8',
      stopIndex: 1,
      patrolId: 81,
      evidence: { signboardCode: 'TREE-003', location: HILLSIDE },
    })
    expect(checkin.ok).toBe(true)
    expect(checkin.receipt?.treeCode).toBe('TREE-003')
    expect(checkin.receipt?.source).toBe('明确编号')

    const confirm = confirmVisit(checkin.receipt!.id)
    expect(confirm.ok).toBe(true)

    const stops = listRouteStops('R8')
    expect(stops[0].state).toBe('待核')
    expect(stops[1].state).toBe('已到访')
  })

  it('南坡仍能独立继续', () => {
    const north = checkinVisit({
      route: 'R8',
      stopIndex: 0,
      patrolId: 81,
      evidence: { signboardCode: 'TREE-002', location: NORTH },
    })
    expect(north.ok).toBe(true)

    const south = checkinVisit({
      route: 'R9',
      stopIndex: 0,
      evidence: { signboardCode: 'TREE-001', location: SOUTH },
    })
    expect(south.ok).toBe(true)
    expect(south.receipt?.treeCode).toBe('TREE-001')

    expect(getStopReceipts('R8').filter((r) => r.state !== '已撤销')).toHaveLength(1)
    expect(getStopReceipts('R9').filter((r) => r.state !== '已撤销')).toHaveLength(1)
  })
})

describe('撤销旧停靠项，接班人持明确二号重新核对', () => {
  it('接班人重新提交北坡到访，巡查记录关联此前挂牌与本次定位', () => {
    // 原巡查员凭当时可验树牌提交的旧到访（尚未确认）
    const oldCheckin = checkinVisit({
      route: 'R8',
      stopIndex: 0,
      patrolId: 81,
      evidence: { signboardCode: 'TREE-002', location: NORTH },
    })
    expect(oldCheckin.ok).toBe(true)
    const oldReceipt = oldCheckin.receipt!

    // 主管同意撤销尚未签的旧停靠项
    const revoke = revokeVisit(oldReceipt.id)
    expect(revoke.ok).toBe(true)
    expect(revoke.receipt?.state).toBe('已撤销')

    // 已撤销后路线列表回到待核，不显示成南坡
    const pending = listRouteStops('R8')[0]
    expect(pending.state).toBe('待核')
    expect(pending.treeCode).toBeNull()

    // 接班人持明确二号进入原任务，重新提交对北坡的到访
    const renewed = checkinVisit({
      route: 'R8',
      stopIndex: 0,
      patrolId: 81,
      claimCode: 'TREE-002',
      evidence: { location: NORTH_AGAIN },
    })
    expect(renewed.ok).toBe(true)
    expect(renewed.receipt?.source).toBe('新领用')
    expect(renewed.receipt?.treeCode).toBe('TREE-002')
    // 此前所用的挂牌被沿用，本次生效定位被采纳
    expect(renewed.receipt?.signboardCode).toBe('TREE-002')
    expect(renewed.receipt?.location).toEqual(NORTH_AGAIN)
    expect(renewed.receipt?.locationSource).toBe('现场定位')

    // 新旧回执形成接替链，旧依据仍可查看
    const history = getStopReceipts('R8')
    expect(history).toHaveLength(2)
    expect(history[0].id).toBe(oldReceipt.id)
    expect(history[0].state).toBe('已撤销')
    expect(history[0].stopValue).toBe('朴树')
    expect(history[0].supersededBy).toBe(renewed.receipt!.id)

    const confirm = confirmVisit(renewed.receipt!.id)
    expect(confirm.ok).toBe(true)

    // 巡查记录关联此前所用的挂牌和这次已生效的定位结果
    const patrol = listRows('patrol').find((r) => Number(r.id) === 81)!
    expect(patrol['到访停靠']).toBe('朴树')
    expect(patrol['到访树木']).toBe('TREE-002')
    expect(patrol['到访挂牌']).toBe('TREE-002')
    expect(patrol['到访定位']).toBe('39.96005,116.31004')
    expect(patrol['到访回执']).toBe(renewed.receipt!.id)

    // 按旧文字保存的原停靠依据仍可查看，未被改写
    const route = listRows('route').find((r) => Number(r.id) === 8)!
    expect(route['途经树木']).toBe('朴树,TREE-003')

    // 路线列表最终显示北坡到访落在二号树
    const final = listRouteStops('R8')[0]
    expect(final.state).toBe('已到访')
    expect(final.treeCode).toBe('TREE-002')
  })

  it('已确认的到访不能撤销，已撤销的不能确认', () => {
    const checkin = checkinVisit({
      route: 'R8',
      stopIndex: 0,
      patrolId: 81,
      evidence: { signboardCode: 'TREE-002', location: NORTH },
    })
    const receipt = checkin.receipt!
    expect(confirmVisit(receipt.id).ok).toBe(true)
    expect(revokeVisit(receipt.id).ok).toBe(false)

    const another = checkinVisit({
      route: 'R9',
      stopIndex: 0,
      evidence: { signboardCode: 'TREE-001', location: SOUTH },
    })
    expect(revokeVisit(another.receipt!.id).ok).toBe(true)
    expect(confirmVisit(another.receipt!.id).ok).toBe(false)
  })
})
