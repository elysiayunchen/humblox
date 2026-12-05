import { describe, expect, it } from 'vitest'
import {
  SEPARATION_SEGMENT,
  chunkWindow,
  isSeparationSupported,
  overlapAdd,
  planChunks,
} from '@core/separate'

describe('planChunks', () => {
  it('比一块短的录音只切一块，validLength 就是全长', () => {
    const plan = planChunks(1000, 4096, 0.25)
    expect(plan).toEqual([{ start: 0, validLength: 1000 }])
  })

  it('按 (1 - overlap) 的步长推进，块与块之间真重叠', () => {
    const plan = planChunks(10_000, 4096, 0.25)
    expect(plan.map((item) => item.start)).toEqual([0, 3072, 6144, 9216])
    expect(4096 - 3072).toBe(Math.round(4096 * 0.25))
  })

  it('末尾那块允许超出原信号，validLength 说清哪一段是真的', () => {
    const plan = planChunks(10_000, 4096, 0.25)
    const last = plan[plan.length - 1]
    if (last === undefined) throw new Error('应当切出至少一块')
    expect(last.start + last.validLength).toBe(10_000)
    expect(last.validLength).toBeLessThan(SEPARATION_SEGMENT)
  })

  it('空信号和非法参数都不会悄悄产出怪结果', () => {
    expect(planChunks(0)).toEqual([])
    expect(planChunks(-5)).toEqual([])
    expect(() => planChunks(100, 0)).toThrow()
    expect(() => planChunks(100, 4096, 1)).toThrow()
  })
})

describe('chunkWindow', () => {
  it('两端压到接近 0，中间是 1，接缝处不会有台阶', () => {
    const window = chunkWindow(1024)
    // 半个升余弦：0 号点不是严格 0，是 (π/N)² 量级的极小值，够小就不会听到台阶
    expect(window[0]).toBeLessThan(1e-4)
    expect(window[512]).toBeCloseTo(1, 3)
    expect(window[1023]).toBeLessThan(1e-4)
  })

  it('长度 1 的退化情况直接给 1，不产生 NaN', () => {
    expect(Array.from(chunkWindow(1))).toEqual([1])
  })
})

describe('overlapAdd', () => {
  it('重叠区归一化之后不出现音量鼓包', () => {
    // 每块都是常数 0.5：拼回去整段都该是 0.5，接缝处不许凸起或塌陷
    const segment = 1024
    const total = 3000
    const plan = planChunks(total, segment, 0.25)
    const parts = plan.map(() => new Float32Array(segment).fill(0.5))
    const out = overlapAdd(parts, plan, total, segment)

    expect(out.length).toBe(total)
    let min = Infinity
    let max = -Infinity
    for (const value of out) {
      min = Math.min(min, value)
      max = Math.max(max, value)
    }
    expect(min).toBeCloseTo(0.5, 5)
    expect(max).toBeCloseTo(0.5, 5)
  })

  it('末尾补零的块不会把结果拉低', () => {
    const segment = 512
    const total = 700
    const plan = planChunks(total, segment, 0.5)
    // 第一块有音频，第二块（超出原信号的部分）是零，模拟模型对补零段输出静音
    const parts = plan.map((item, index) => {
      const part = new Float32Array(segment).fill(0.25)
      if (index === 1) part.fill(0, item.validLength)
      return part
    })
    const out = overlapAdd(parts, plan, total, segment)
    const tail = out[total - 1]
    expect(tail).toBeGreaterThan(0.15)
  })

  it('块数少于计划时跳过缺失的块，不抛错', () => {
    const segment = 256
    const plan = planChunks(600, segment, 0.5)
    const out = overlapAdd([new Float32Array(segment).fill(1)], plan, 600, segment)
    expect(out[0]).toBeCloseTo(1, 3)
    expect(out[599]).toBe(0)
  })
})

describe('isSeparationSupported', () => {
  it('没有 navigator.gpu 就说不支持（WASM 兜底实测不可用，不放行）', () => {
    expect(isSeparationSupported()).toBe(typeof navigator !== 'undefined' && 'gpu' in navigator)
  })
})
