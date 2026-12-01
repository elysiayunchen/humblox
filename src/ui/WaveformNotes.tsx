/**
 * 波形叠加音符。
 *
 * 上半部分是按音高摆放的音符块，下半是原始录音的波形，共用一条时间轴。
 * 这样一眼能看出「这个音对应我哼的哪一段」——光看音符表是判断不了的。
 */
import { useEffect, useRef } from 'react'
import type { RawNote } from '@core/types'
import type { WaveformData } from '@core/waveform'

interface WaveformNotesProps {
  waveform: WaveformData
  notes: readonly RawNote[]
}

export function WaveformNotes({ waveform, notes }: WaveformNotesProps): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (canvas !== null) {
      paintWaveformNotes(canvas, waveform, notes)
    }
  }, [waveform, notes])

  return <canvas ref={canvasRef} className="waveform-notes" data-testid="waveform-notes" />
}

function paintWaveformNotes(
  canvas: HTMLCanvasElement,
  waveform: WaveformData,
  notes: readonly RawNote[],
): void {
  const context = canvas.getContext('2d')
  if (context === null) return

  const cssWidth = canvas.clientWidth
  const cssHeight = canvas.clientHeight
  if (cssWidth === 0 || cssHeight === 0) return

  const dpr = window.devicePixelRatio || 1
  const targetWidth = Math.round(cssWidth * dpr)
  const targetHeight = Math.round(cssHeight * dpr)
  if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
    canvas.width = targetWidth
    canvas.height = targetHeight
  }

  context.setTransform(dpr, 0, 0, dpr, 0, 0)
  context.clearRect(0, 0, cssWidth, cssHeight)

  const styles = getComputedStyle(canvas)
  const accent = styles.getPropertyValue('--accent').trim() || '#d4698a'
  const dim = styles.getPropertyValue('--text-dim').trim() || '#6f6d68'
  const border = styles.getPropertyValue('--border').trim() || '#e3e2df'

  const duration = Math.max(waveform.durationSec, 0.1)
  const xOf = (seconds: number): number => (seconds / duration) * cssWidth

  // 上下分区：上面放音符，下面放波形，中间留一道分隔
  const notesHeight = cssHeight * 0.56
  const waveTop = cssHeight * 0.64
  const waveHeight = cssHeight - waveTop

  // 音符的纵向范围按实际音高取，至少撑开一个八度，免得单个音贴着边
  let minMidi = 48
  let maxMidi = 72
  if (notes.length > 0) {
    const midis = notes.map((note) => note.midi)
    minMidi = Math.min(...midis)
    maxMidi = Math.max(...midis)
    if (maxMidi - minMidi < 12) {
      const center = (minMidi + maxMidi) / 2
      minMidi = center - 6
      maxMidi = center + 6
    }
    minMidi -= 1
    maxMidi += 1
  }
  const yOf = (midi: number): number =>
    notesHeight - ((midi - minMidi) / (maxMidi - minMidi)) * notesHeight

  // 分隔线
  context.strokeStyle = border
  context.lineWidth = 1
  context.beginPath()
  context.moveTo(0, waveTop - 4.5)
  context.lineTo(cssWidth, waveTop - 4.5)
  context.stroke()

  // 波形：以中线对称
  context.fillStyle = dim
  context.globalAlpha = 0.45
  const peaks = waveform.peaks
  const barWidth = cssWidth / Math.max(peaks.length, 1)
  const centerY = waveTop + waveHeight / 2
  for (let i = 0; i < peaks.length; i += 1) {
    const height = Math.max((peaks[i] ?? 0) * waveHeight * 0.92, 1)
    context.fillRect(i * barWidth, centerY - height / 2, Math.max(barWidth - 0.4, 0.6), height)
  }
  context.globalAlpha = 1

  // 音符块
  context.fillStyle = accent
  for (const note of notes) {
    const x = xOf(note.startSeconds)
    const width = Math.max(xOf(note.durSeconds), 2)
    const y = yOf(note.midi) - 4.5
    context.globalAlpha = 0.55 + Math.min(note.amplitude, 1) * 0.45
    context.fillRect(x, y, width, 9)
  }
  context.globalAlpha = 1
}
