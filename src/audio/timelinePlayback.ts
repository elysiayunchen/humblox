/**
 * 多轨播放调度。
 *
 * 一条轨一个音色，各自排程，但**共用同一个 AudioContext 起点**——
 * 这是多轨能不能对齐的关键。如果每轨各自「现在开始播」，
 * 音色加载快慢不同就会错位，听感上是一团糊。
 *
 * 做法：先把所有涉及到的音色全部加载完，再统一算一个起点，
 * 然后一次性把每条轨排上去。代价是「第一次播放要等音色」，
 * 但换来的是准确的同步——这个取舍对拼歌没有第二种选择。
 */
import {
  scheduleTimeline,
  timelineDurationSec,
  type NoteSource,
  type Track,
} from '@core/timeline'
import { audioContext, loadInstrument, playInstrument, type InstrumentPlayback } from './instruments'

/** 排程留一点提前量，避免第一次排的音符被丢（渲染线程还可能卡一下） */
const LEAD_SEC = 0.12

export interface TimelinePlayback {
  stop: () => void
  /** 音色加载完、全部排程完毕。失败时 reject */
  ready: Promise<void>
  /** 整首多长，秒 */
  durationSec: number
  /** 当前播放到第几秒。没在播就是 0 */
  positionSec: () => number
  /** 还在播吗。播完返回 false */
  isPlaying: () => boolean
  /** 这次播放用了哪些音色，界面可以说「正在准备竖琴……」 */
  instrumentIds: string[]
}

export function playTimeline(
  tracks: readonly Track[],
  sources: ReadonlyMap<string, NoteSource>,
): TimelinePlayback {
  const ctx = audioContext()
  const scheduled = scheduleTimeline(tracks, sources)
  const playable = scheduled.filter((item) => item.notes.length > 0)
  const instrumentIds = [...new Set(playable.map((item) => item.instrumentId))]
  const durationSec = timelineDurationSec(tracks)

  let stopped = false
  let failed = false
  let startAtCtx = 0
  let handles: InstrumentPlayback[] = []

  const ready = (async (): Promise<void> => {
    if (playable.length === 0) return
    await Promise.all(instrumentIds.map((id) => loadInstrument(id)))
    if (stopped) return

    // 音色齐了才算起点，这时候排程几乎瞬时完成，误差在 1ms 内
    startAtCtx = ctx.currentTime + LEAD_SEC
    handles = playable.map((item) =>
      playInstrument(item.notes, {
        instrumentId: item.instrumentId,
        startAtCtxSec: startAtCtx,
      }),
    )
    await Promise.all(handles.map((handle) => handle.ready))
  })().catch((error: unknown) => {
    failed = true
    throw error instanceof Error ? error : new Error(String(error))
  })

  return {
    durationSec,
    ready,
    instrumentIds,
    stop: () => {
      stopped = true
      for (const handle of handles) handle.stop()
      handles = []
    },
    positionSec: () => {
      if (stopped || startAtCtx === 0) return 0
      const elapsed = ctx.currentTime - startAtCtx
      if (elapsed <= 0) return 0
      return Math.min(elapsed, durationSec)
    },
    isPlaying: () => {
      if (stopped || failed) return false
      // 起点还没定 = 音色还在加载。这时候算「在播」，否则播放头的
      // 循环会立刻退出，等音色加载完也不会有任何反馈
      if (startAtCtx === 0) return true
      return ctx.currentTime - startAtCtx < durationSec
    },
  }
}
