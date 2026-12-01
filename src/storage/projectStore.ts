/**
 * 工程文件格式 v1。
 *
 * 目标只有一个：**关掉页面，下次打开东西还在**。M1 阶段工程里只有哼唱片段，
 * 到 M2 拼歌的时候 clips 直接就是积木的来源，格式不用改。
 *
 * 设计取舍：
 * - 原始录音（Blob）一定要存，这是 P5「原声永存」的落点；转谱结果只是它的一种解释。
 * - notes 的 time 单位仍是秒，不是拍。量化和调性要到 M3 才做，v1 不假装自己有。
 * - 带 format 和 version 两个字段，以后格式变了能认出来并拒绝，而不是读出半截乱数据。
 */
import type { RawNote } from '@core/types'
import { PROJECT_STORE, withStore } from './db'

export interface ProjectClip {
  id: string
  createdAt: number
  /** 录音时长，秒 */
  durationSec: number
  /** 原始录音，永不覆盖 */
  audio: Blob
  audioType: string
  /** 转谱结果，单位秒 */
  notes: RawNote[]
  /** 转谱时用的灵敏度 0–1。v1 的老数据没有这个字段，读的时候按默认 0.5 处理 */
  sensitivity?: number
  /** 当前用哪个音色。老数据没有就按默认钢琴 */
  instrumentId?: string
  /** 转谱当时的引擎信息，方便以后复现和排查 */
  transcribe: {
    rawCount: number
    inferenceMs: number
    backend: string
  }
}

export interface ProjectFileV1 {
  format: 'humblox-project'
  version: 1
  savedAt: number
  clips: ProjectClip[]
}

const PROJECT_KEY = 'current'
const FORMAT = 'humblox-project'
const VERSION = 1

export function emptyProject(): ProjectFileV1 {
  return { format: FORMAT, version: VERSION, savedAt: Date.now(), clips: [] }
}

export async function loadProject(): Promise<ProjectFileV1 | null> {
  const stored = await withStore<ProjectFileV1>(PROJECT_STORE, 'readonly', (store) =>
    store.get(PROJECT_KEY),
  )
  if (stored === undefined || stored === null) return null
  // 格式对不上就当作没有，别把半截脏数据塞进界面
  if (stored.format !== FORMAT || stored.version !== VERSION) return null
  if (!Array.isArray(stored.clips)) return null
  return stored
}

export async function saveProject(file: ProjectFileV1): Promise<void> {
  await withStore(PROJECT_STORE, 'readwrite', (store) => {
    store.put(file, PROJECT_KEY)
  })
}

/** 追加一个片段。同 id 会覆盖，方便以后做「重录这一段」。 */
export async function addClip(clip: ProjectClip): Promise<ProjectFileV1> {
  const current = (await loadProject()) ?? emptyProject()
  const next: ProjectFileV1 = {
    ...current,
    savedAt: Date.now(),
    clips: [...current.clips.filter((item) => item.id !== clip.id), clip],
  }
  await saveProject(next)
  return next
}

export async function removeClip(id: string): Promise<ProjectFileV1> {
  const current = (await loadProject()) ?? emptyProject()
  const next: ProjectFileV1 = {
    ...current,
    savedAt: Date.now(),
    clips: current.clips.filter((item) => item.id !== id),
  }
  await saveProject(next)
  return next
}

export async function clearProject(): Promise<void> {
  await withStore(PROJECT_STORE, 'readwrite', (store) => {
    store.delete(PROJECT_KEY)
  })
}
