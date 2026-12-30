/**
 * 把「找调（theory.ts）」与「节拍（rhythm.ts）」两个内核接到一段录音上的一层薄胶水。
 *
 * 纯函数，不碰浏览器 API。一段录音进来：
 * 1. 分析它自己的调性与速度（analyzeSource）；
 * 2. 贴进整首歌的调（fitSourceNotes：对调 + 贴调），再按「整齐 / 自然」滑杆做量化（quantizeNotes）。
 *
 * source.notes 永远是「当前呈现」，source.rawNotes 保留转谱刚出来的原样；
 * 换调式、拖滑杆时都从 rawNotes 重算，不叠着改。
 */
import type { RawNote } from './types'
import { UNCERTAIN_KEY_CONFIDENCE, estimateKey, fitNotesToKey, type MusicalKey, type Mode } from './theory'
import { analyzeRhythm, quantizeNotes, type TempoTrack } from './rhythm'

/** 一段录音的分析结果，随工程存进 ProjectSource.analysis */
export interface SourceAnalysis {
  /** 这段录音自己听起来是什么调 */
  key: MusicalKey
  /** 找调把握 0–1 */
  keyConfidence: number
  /** 把握不大时给的另一个候选（PLAN 6.6 第 1 条，让用户听两种再选） */
  alternative?: MusicalKey
  /** 估出来的速度，每分钟拍数 */
  bpm: number
  /** 拍点原点（秒） */
  originSec: number
  /** 节拍把握 0–1 */
  beatConfidence: number
}

export const GROOVE_MIN = 0
export const GROOVE_MAX = 1
/** 「整齐 / 自然」滑杆默认停在「自然」：不把已经好听的录音改样 */
export const DEFAULT_GROOVE = 0
const MIN_BPM = 40
const MAX_BPM = 200

function clamp(value: number, low: number, high: number): number {
  if (!Number.isFinite(value)) return low
  return Math.min(Math.max(value, low), high)
}

/** 分析一段转谱音符自己的调性与速度 */
export function analyzeSource(notes: readonly RawNote[]): SourceAnalysis {
  const keyEstimate = estimateKey(notes)
  const tempo = analyzeRhythm(notes)
  const alternative =
    keyEstimate.confidence < UNCERTAIN_KEY_CONFIDENCE
      ? keyEstimate.alternatives[0]
      : undefined
  return {
    key: keyEstimate.key,
    keyConfidence: keyEstimate.confidence,
    alternative:
      alternative === undefined ? undefined : { tonic: alternative.tonic, mode: alternative.mode },
    bpm: tempo.bpm,
    originSec: tempo.originSec,
    beatConfidence: tempo.confidence,
  }
}

/** 用分析结果拼出节拍对象；可选把速度换成整首歌的速度（bpmOverride） */
export function rhythmForAnalysis(analysis: SourceAnalysis, bpmOverride?: number): TempoTrack {
  const raw = bpmOverride ?? analysis.bpm
  const bpm = clamp(raw, MIN_BPM, MAX_BPM)
  return {
    bpm,
    beatSeconds: 60 / bpm,
    originSec: analysis.originSec,
    confidence: analysis.beatConfidence,
  }
}

/**
 * 把一段录音的原始音符贴进整首歌的调，并按「整齐 / 自然」滑杆量化。
 * groove = 0 时节奏原样（只动音高）；groove = 1 时起止点全落到八分网格上。
 */
export function fitSourceNotes(
  rawNotes: readonly RawNote[],
  analysis: SourceAnalysis,
  songKey: MusicalKey,
  groove: number,
  options: { bpm?: number } = {},
): RawNote[] {
  const fitted = fitNotesToKey(rawNotes, analysis.key, songKey)
  const rhythm = rhythmForAnalysis(analysis, options.bpm)
  return quantizeNotes(fitted, rhythm, clamp(groove, GROOVE_MIN, GROOVE_MAX))
}

/** 在「明亮」（大调）与「忧郁」（小调）之间切换，主音不变 */
export function toggleKeyMode(key: MusicalKey): MusicalKey {
  const mode: Mode = key.mode === 'major' ? 'minor' : 'major'
  return { tonic: key.tonic, mode }
}

/** 供界面显示：此刻的「感觉」是明亮还是忧郁 */
export function keyModeLabel(key: MusicalKey): '明亮' | '忧郁' {
  return key.mode === 'major' ? '明亮' : '忧郁'
}