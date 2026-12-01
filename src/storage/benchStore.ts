/**
 * 基准集存储。
 *
 * 用 IndexedDB 而不是 localStorage：录音是二进制 Blob，localStorage 只吃字符串，
 * base64 会让体积膨胀三分之一，还会在转换时卡住主线程。
 *
 * 开库统一走 storage/db.ts——IndexedDB 的版本号是数据库级的，各模块各开各的会撞车。
 */
import type { RawNote } from '@core/types'
import { BENCH_STORE, withStore } from './db'

/** 四组覆盖：熟歌、自创、慢速长音、高音区。分组决定提示语，也决定怎么分析错误。 */
export type BenchGroup = 'familiar' | 'invented' | 'sustained' | 'high'

export const GROUP_ORDER: readonly BenchGroup[] = ['familiar', 'invented', 'sustained', 'high']

export const GROUP_META: Record<BenchGroup, { name: string; prompt: string }> = {
  familiar: { name: '熟歌', prompt: '哼一段你从小就会的歌，比如生日歌、小星星。别唱词，用「啦」。' },
  invented: { name: '自创', prompt: '随口编一段，想到什么哼什么。不用好听，随便。' },
  sustained: { name: '慢速长音', prompt: '慢慢哼，每个音拖长一点，像「啊——啊——」。' },
  high: { name: '高音区', prompt: '用你舒服的高音区哼，别硬撑。' },
}

export interface BenchEntry {
  id: string
  /** 在基准集里的序号，从 1 开始 */
  index: number
  group: BenchGroup
  createdAt: number
  /** 录音时长，秒 */
  durationSec: number
  /** 原始录音，永远保留 */
  audio: Blob
  /** 转谱结果（已合并整理过） */
  notes: RawNote[]
  /** 整理前的原始碎片数 */
  rawCount: number
  inferenceMs: number
  audioMs: number
  backend: string
  /** 人工评分：这段转出来像不像你哼的，1 到 5。未评为 null */
  score: number | null
  comment: string
}

export async function putEntry(entry: BenchEntry): Promise<void> {
  await withStore(BENCH_STORE, 'readwrite', (store) => {
    store.put(entry)
  })
}

export async function listEntries(): Promise<BenchEntry[]> {
  const all = await withStore<BenchEntry[]>(BENCH_STORE, 'readonly', (store) => store.getAll())
  return (all ?? []).sort((a, b) => a.index - b.index)
}

export async function deleteEntry(id: string): Promise<void> {
  await withStore(BENCH_STORE, 'readwrite', (store) => {
    store.delete(id)
  })
}

export async function clearEntries(): Promise<void> {
  await withStore(BENCH_STORE, 'readwrite', (store) => {
    store.clear()
  })
}

/** Blob 转 base64，导出 JSON 时用。 */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = reader.result
      if (typeof result !== 'string') {
        reject(new Error('读取录音失败'))
        return
      }
      // data:audio/webm;base64,xxxx → 只留逗号后面那段
      const commaIndex = result.indexOf(',')
      resolve(commaIndex >= 0 ? result.slice(commaIndex + 1) : result)
    }
    reader.onerror = () => reject(reader.error ?? new Error('读取录音失败'))
    reader.readAsDataURL(blob)
  })
}
