/**
 * 实时音高线。
 *
 * 录音时跟着你的声音画一条线，纵轴是音高、横轴是时间，样式参考 K 歌的音准线。
 * 作用是让人**看见**它听懂了什么——只给数字（多少 dB、什么音名），
 * 用户其实判断不了自己刚才哼的跟它是怎么对应的。
 *
 * 直接操作 canvas，不走 React 渲染：一秒六十帧，setState 会拖垮主线程。
 */
import { useEffect, useRef } from 'react'
import { hzToMidiOrNull, type PitchTrack } from '@audio/pitchTrack'

/** 视野里显示最近多少秒 */
const WINDOW_SEC = 8
/** 纵轴范围：A2 到 C6，覆盖绝大多数人的哼唱音域 */
const MIN_MIDI = 45
const MAX_MIDI = 84

interface PitchTimelineProps {
  track: PitchTrack | null
  active: boolean
}

export function PitchTimeline({ track, active }: PitchTimelineProps): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    if (!active || track === null) return undefined

    let raf = 0
    const draw = (): void => {
      const canvas = canvasRef.current
      if (canvas !== null) {
        paintPitch(canvas, track)
      }
      raf = requestAnimationFrame(draw)
    }
    draw()

    return () => cancelAnimationFrame(raf)
  }, [active, track])

  return <canvas ref={canvasRef} className="pitch-line" data-testid="pitch-line" />
}

function paintPitch(canvas: HTMLCanvasElement, track: PitchTrack): void {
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
  const border = styles.getPropertyValue('--border').trim() || '#e3e2df'

  const now = track.now()
  const startT = Math.max(0, now - WINDOW_SEC)
  const span = Math.max(now - startT, 0.6)

  const xOf = (t: number): number => ((t - startT) / span) * cssWidth
  const yOf = (midi: number): number =>
    cssHeight - ((midi - MIN_MIDI) / (MAX_MIDI - MIN_MIDI)) * cssHeight

  // 八度参考线：给一点纵向方位感，不然一条线飘着看不出音高
  context.strokeStyle = border
  context.lineWidth = 1
  for (let midi = MIN_MIDI; midi <= MAX_MIDI; midi += 12) {
    const y = yOf(midi)
    context.beginPath()
    context.moveTo(0, y)
    context.lineTo(cssWidth, y)
    context.stroke()
  }

  // 音高折线。检测失败的时刻必须断开，不能连成一条假线。
  context.strokeStyle = accent
  context.lineWidth = 2.4
  context.lineJoin = 'round'
  context.lineCap = 'round'
  context.beginPath()

  let started = false
  let lastPoint: { x: number; y: number } | null = null

  for (const point of track.points) {
    if (point.t < startT) continue
    const midi = hzToMidiOrNull(point.hz)
    if (midi === null) {
      started = false
      continue
    }
    const x = xOf(point.t)
    const y = yOf(midi)
    if (!started) {
      context.moveTo(x, y)
      started = true
    } else {
      context.lineTo(x, y)
    }
    lastPoint = { x, y }
  }
  context.stroke()

  // 当前音高的圆点，让"现在这一下"有落点
  if (lastPoint !== null) {
    context.fillStyle = accent
    context.beginPath()
    context.arc(lastPoint.x, lastPoint.y, 3.5, 0, Math.PI * 2)
    context.fill()
  }
}
