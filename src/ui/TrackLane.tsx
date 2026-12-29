/**
 * 时间轴上的一条轨道，以及轨道里的片段块。
 *
 * 片段块是「自由排版」的落点：按住拖动改位置，拖到哪就在哪。
 * 但拖动过程中不写库，松手才提交——每移动 1px 就写一次 IndexedDB
 * 会让拖动卡成幻灯片。
 */
import { useCallback, useRef, useState } from 'react'
import {
  MIN_CLIP_SEC,
  SNAP_SEC,
  clampStartSec,
  clipInstrumentId,
  snapSec,
  type Track,
  type TrackClip,
} from '@core/timeline'
import { findInstrument } from '@audio/instruments'
import type { ProjectSource } from '@storage/projectStore'

/** 轨头宽度，px。时间刻度尺要从这里开始对齐 */
export const TRACK_HEAD_WIDTH = 118
/** 每条轨的高度，px */
export const TRACK_HEIGHT = 58

export interface TrackLaneProps {
  track: Track
  sources: ReadonlyMap<string, ProjectSource>
  pxPerSec: number
  /**
   * 轨道条宽度（px）。必须和刻度尺、内容区完全一致——
   * 之前这里写死 30 秒，内容区却是按时长算的，两边差出的一大截没有刻度线，
   * 积木拖进去就成了「飘在空白里的残影」。
   */
  laneWidth: number
  /** 轨道序号，用来轮换片段颜色 */
  index: number
  selectedClipId: string | null
  onSelectClip: (clipId: string | null) => void
  onMoveClip: (clipId: string, startSec: number) => void
  onResizeClip: (clipId: string, durationSec: number) => void
  onToggleMute: (muted: boolean) => void
  onRemoveTrack: () => void
}

export function TrackLane(props: TrackLaneProps): React.JSX.Element {
  const {
    track,
    sources,
    pxPerSec,
    laneWidth,
    index,
    selectedClipId,
    onSelectClip,
    onMoveClip,
    onResizeClip,
    onToggleMute,
    onRemoveTrack,
  } = props

  // 同一轨里可能一块古筝、一块长笛；轨头写「多种音色」，点开单块才显示具体是哪个
  const clipInstruments = new Set(track.clips.map((clip) => clipInstrumentId(track, clip)))
  const instrumentText =
    clipInstruments.size > 1
      ? '多种音色'
      : instrumentName([...clipInstruments][0] ?? track.instrumentId)
  // 选中这条轨上的任意一块时，轨头的小操作保持可见，鼠标移开也找得到
  const hasSelection =
    selectedClipId !== null && track.clips.some((clip) => clip.id === selectedClipId)

  return (
    <div className="tl-row" style={{ height: TRACK_HEIGHT }} data-testid="track-row">
      <div
        className={`tl-head${track.muted ? ' muted' : ''}${hasSelection ? ' active' : ''}`}
        style={{ width: TRACK_HEAD_WIDTH }}
        onClick={() => {
          onSelectClip(null)
        }}
      >
        <div className="tl-head-top">
          <span className="tl-name" title={track.name}>
            {track.name}
          </span>
          <button
            className="tl-icon"
            onClick={(event) => {
              event.stopPropagation()
              onToggleMute(!track.muted)
            }}
            data-testid="track-mute"
            aria-pressed={track.muted}
            title={track.muted ? '取消静音' : '静音'}
          >
            {track.muted ? '静' : '响'}
          </button>
        </div>
        <div className="tl-head-bottom">
          <span className="tl-inst">{instrumentText}</span>
          <button
            className="tl-icon tl-icon-warn"
            onClick={(event) => {
              event.stopPropagation()
              onRemoveTrack()
            }}
            data-testid="track-remove"
            title="删掉这条轨"
          >
            ×
          </button>
        </div>
      </div>

      <div
        className="tl-lane"
        style={{ width: `${laneWidth}px` }}
        onClick={() => {
          onSelectClip(null)
        }}
      >
        {track.clips.map((clip) => {
          const source = sources.get(clip.sourceId)
          return (
            <ClipBlock
              key={clip.id}
              clip={clip}
              source={source}
              pxPerSec={pxPerSec}
              index={index}
              instrumentText={instrumentName(clipInstrumentId(track, clip))}
              selected={clip.id === selectedClipId}
              onSelect={() => {
                onSelectClip(clip.id)
              }}
              onMove={(startSec) => onMoveClip(clip.id, startSec)}
              onResize={(durationSec) => onResizeClip(clip.id, durationSec)}
            />
          )
        })}
      </div>
    </div>
  )
}

/** 横向滚动容器。拖到视口边缘时它要自己滚起来，不然块会「消失」在视野外。 */
function findScroller(node: HTMLElement): HTMLElement | null {
  return node.closest('.tl-scroll')
}

/** 指针贴近视口左右边缘时让容器往那个方向滚，速度和超出量成正比。 */
function autoScroll(scroller: HTMLElement, clientX: number): void {
  const rect = scroller.getBoundingClientRect()
  const edge = 90
  if (clientX > rect.right - edge) {
    scroller.scrollLeft += (clientX - (rect.right - edge)) / 3
  } else if (clientX < rect.left + edge) {
    scroller.scrollLeft -= (rect.left + edge - clientX) / 3
  }
}

interface ClipBlockProps {
  clip: TrackClip
  source: ProjectSource | undefined
  pxPerSec: number
  index: number
  instrumentText: string
  selected: boolean
  onSelect: () => void
  onMove: (startSec: number) => void
  onResize: (durationSec: number) => void
}

function ClipBlock(props: ClipBlockProps): React.JSX.Element {
  const { clip, source, pxPerSec, index, instrumentText, selected, onSelect, onMove, onResize } =
    props

  /** 拖动期间的临时位置。null 表示没在拖，用 clip.startSec */
  const [dragStart, setDragStart] = useState<number | null>(null)
  /** 拉伸期间的临时长度 */
  const [dragDuration, setDragDuration] = useState<number | null>(null)
  const dragRef = useRef<{ pointerId: number; originX: number; originStart: number } | null>(null)
  const resizeRef = useRef<{ pointerId: number; originX: number; originDuration: number } | null>(
    null,
  )
  const movedRef = useRef(false)

  const shownStart = dragStart ?? clip.startSec
  const shownDuration = dragDuration ?? clip.durationSec
  const width = Math.max(shownDuration * pxPerSec, 18)

  /** 右边缘拉伸：比原录音长就自动循环，这是「一段旋律重复四遍」的做法 */
  const handleResizeDown = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0) return
      event.stopPropagation()
      onSelect()
      resizeRef.current = {
        pointerId: event.pointerId,
        originX: event.clientX,
        originDuration: clip.durationSec,
      }
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    [clip.durationSec, onSelect],
  )

  const handleResizeMove = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      const resize = resizeRef.current
      if (resize === null || resize.pointerId !== event.pointerId) return
      const deltaSec = (event.clientX - resize.originX) / pxPerSec
      const next = snapSec(resize.originDuration + deltaSec)
      setDragDuration(Math.max(next, MIN_CLIP_SEC))
    },
    [pxPerSec],
  )

  const finishResize = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      const resize = resizeRef.current
      if (resize === null || resize.pointerId !== event.pointerId) return
      resizeRef.current = null
      try {
        event.currentTarget.releasePointerCapture(event.pointerId)
      } catch {
        // 已释放
      }
      if (dragDuration !== null && Math.abs(dragDuration - clip.durationSec) > 1e-6) {
        onResize(dragDuration)
      }
      setDragDuration(null)
    },
    [clip.durationSec, dragDuration, onResize],
  )

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return
      event.stopPropagation()
      onSelect()
      dragRef.current = {
        pointerId: event.pointerId,
        originX: event.clientX,
        originStart: clip.startSec,
      }
      movedRef.current = false
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    [clip.startSec, onSelect],
  )

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current
      if (drag === null || drag.pointerId !== event.pointerId) return
      const deltaSec = (event.clientX - drag.originX) / pxPerSec
      if (Math.abs(event.clientX - drag.originX) > 3) movedRef.current = true
      setDragStart(clampStartSec(snapSec(drag.originStart + deltaSec)))

      // 拖到视口边缘就自动滚：没有这个，想拖到远处根本拖不过去——
      // 块在屏幕外继续跑，看起来就像「消失在空白里」
      const scroller = findScroller(event.currentTarget)
      if (scroller !== null) autoScroll(scroller, event.clientX)
    },
    [pxPerSec],
  )

  const finishDrag = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current
      if (drag === null || drag.pointerId !== event.pointerId) return
      dragRef.current = null
      try {
        event.currentTarget.releasePointerCapture(event.pointerId)
      } catch {
        // 已经释放过就算了
      }
      if (dragStart !== null && Math.abs(dragStart - clip.startSec) > 1e-6) {
        onMove(dragStart)
      }
      // 松手后把块滚回视野里：拖远了的话，块此刻多半在屏幕外。
      // 必须等 React 把时间轴扩到新宽度之后再滚——松手瞬间容器还是旧宽度，
      // 根本滚不动（实测 scrollLeft 卡在 0）。元素引用先存下来，回调里再用。
      if (dragStart !== null) {
        const blockEl = event.currentTarget
        const targetLeft = dragStart * pxPerSec - 120
        window.setTimeout(() => {
          const scroller = findScroller(blockEl)
          if (scroller !== null) {
            scroller.scrollTo({ left: Math.max(0, targetLeft), behavior: 'smooth' })
          }
        }, 80)
      }
      setDragStart(null)
    },
    [clip.startSec, dragStart, onMove, pxPerSec],
  )

  // 拖过之后指针抬起会被当成点击，这里挡掉，免得选中的同时弹出菜单
  const handleClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      event.stopPropagation()
      if (movedRef.current) {
        movedRef.current = false
        return
      }
      onSelect()
    },
    [onSelect],
  )

  const handleMoveKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      const direction = event.key === 'ArrowLeft' ? -1 : 1
      const step = event.shiftKey ? 1 : SNAP_SEC
      onSelect()
      onMove(clampStartSec(snapSec(clip.startSec + direction * step)))
    },
    [clip.startSec, onMove, onSelect],
  )

  const handleResizeKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      event.stopPropagation()
      const direction = event.key === 'ArrowLeft' ? -1 : 1
      const step = event.shiftKey ? 1 : SNAP_SEC
      onSelect()
      onResize(Math.max(MIN_CLIP_SEC, snapSec(clip.durationSec + direction * step)))
    },
    [clip.durationSec, onResize, onSelect],
  )

  const rounds = Math.max(1, Math.ceil(shownDuration / Math.max(source?.durationSec ?? 1, 0.001)))

  return (
    <div
      className={`tl-clip color-${index % 5}${selected ? ' selected' : ''}${dragStart !== null ? ' dragging' : ''}`}
      style={{ left: `${shownStart * pxPerSec}px`, width: `${width}px` }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onClick={handleClick}
      data-testid="clip-block"
      data-clip-id={clip.id}
      data-start-sec={shownStart.toFixed(2)}
      data-duration-sec={shownDuration.toFixed(2)}
    >
      <button
        type="button"
        className="tl-clip-content"
        onKeyDown={handleMoveKeyDown}
        data-testid="clip-keyboard-move"
        aria-label={`片段从 ${shownStart.toFixed(1)} 秒开始，长 ${shownDuration.toFixed(1)} 秒。聚焦后按左右方向键移动，Shift 加速。`}
        aria-keyshortcuts="ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight"
        title="聚焦后按 ←/→ 移动，Shift 加速"
      >
        {source !== undefined && (
          <ClipNotes
            notes={source.notes}
            sourceDuration={source.durationSec}
            rounds={rounds}
            width={width}
            height={TRACK_HEIGHT - 22}
            loopWidth={source.durationSec * pxPerSec}
          />
        )}
        <span className="tl-clip-inst">{instrumentText}</span>
        <span className="tl-clip-label">{shownDuration.toFixed(1)}s</span>
      </button>

      <button
        type="button"
        className="tl-clip-resize"
        onPointerDown={handleResizeDown}
        onPointerMove={handleResizeMove}
        onPointerUp={finishResize}
        onPointerCancel={finishResize}
        onKeyDown={handleResizeKeyDown}
        data-testid="clip-resize"
        aria-label={`调整片段长度，当前 ${shownDuration.toFixed(2)} 秒。聚焦后按左右方向键调整，Shift 加速。`}
        aria-keyshortcuts="ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight"
        title="聚焦后按 ←/→ 调整长度，Shift 加速。也可拖动拉伸"
      />
    </div>
  )
}

/** 片段里的音符缩略图。只画轮廓，够看出「这块是什么形状」就行。 */
function ClipNotes(props: {
  notes: ProjectSource['notes']
  sourceDuration: number
  rounds: number
  width: number
  height: number
  loopWidth: number
}): React.JSX.Element | null {
  const { notes, sourceDuration, rounds, width, height, loopWidth } = props
  if (notes.length === 0) return null

  let minMidi = 127
  let maxMidi = 0
  for (const note of notes) {
    if (note.midi < minMidi) minMidi = note.midi
    if (note.midi > maxMidi) maxMidi = note.midi
  }
  // 只有一两个音时把范围撑开，不然一条线贴边看不出高低
  if (maxMidi - minMidi < 4) {
    minMidi -= 2
    maxMidi += 2
  }
  const span = maxMidi - minMidi

  const bars: Array<{ x: number; y: number; w: number; h: number }> = []
  for (let round = 0; round < rounds; round += 1) {
    const offset = round * loopWidth
    for (const note of notes) {
      const x = offset + (note.startSeconds / sourceDuration) * loopWidth
      if (x > width) continue
      const barWidth = Math.max((note.durSeconds / sourceDuration) * loopWidth, 2)
      const y = height - ((note.midi - minMidi) / span) * height
      bars.push({
        x,
        y: Math.min(Math.max(y, 2), height - 2),
        w: Math.min(barWidth, width - x),
        h: 2.5,
      })
    }
  }

  return (
    <svg className="tl-clip-notes" width={width} height={height} aria-hidden="true">
      {bars.map((bar, i) => (
        <rect
          key={i}
          x={bar.x}
          y={bar.y}
          width={bar.w}
          height={bar.h}
          rx={1}
          opacity={0.75}
        />
      ))}
    </svg>
  )
}

/** 音色显示名。只认音色表这一份，不在界面层另抄一张——抄了就会各改各的。 */
function instrumentName(id: string): string {
  return findInstrument(id)?.name ?? '钢琴'
}

/** 时间刻度尺。整秒带数字，半秒只有短刻度。 */
export function TimelineRuler(props: {
  durationSec: number
  pxPerSec: number
  width: number
}): React.JSX.Element {
  const { durationSec, pxPerSec, width } = props
  const marks: Array<{ sec: number; label: string | null }> = []
  const step = pxPerSec >= 60 ? 1 : pxPerSec >= 30 ? 2 : 5
  const total = Math.max(Math.ceil(durationSec / step) * step, step * 4)
  for (let sec = 0; sec <= total; sec += step) {
    marks.push({ sec, label: `${sec}s` })
  }

  return (
    <div className="tl-ruler" style={{ width: `${width}px` }} data-testid="timeline-ruler">
      {marks.map((mark) => (
        <span key={mark.sec} className="tl-mark" style={{ left: `${mark.sec * pxPerSec}px` }}>
          {mark.label}
        </span>
      ))}
    </div>
  )
}
