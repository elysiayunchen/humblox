/**
 * 录音时的实时频谱。
 *
 * 直接操作 canvas，不走 React 的渲染循环——每帧 setState 会把主线程拖垮，
 * 而这里一秒钟要画六十次。
 */
import { useEffect, useRef } from 'react'
import type { AudioMonitor } from '@audio/audioMonitor'
import { paintSpectrum } from '@audio/spectrumPaint'

interface SpectrumMeterProps {
  monitor: AudioMonitor | null
  active: boolean
}

export function SpectrumMeter({ monitor, active }: SpectrumMeterProps): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    if (!active || monitor === null) return undefined

    let raf = 0
    const draw = (): void => {
      const canvas = canvasRef.current
      if (canvas !== null) {
        paintSpectrum(canvas, monitor)
      }
      raf = requestAnimationFrame(draw)
    }
    draw()

    return () => cancelAnimationFrame(raf)
  }, [active, monitor])

  return <canvas ref={canvasRef} className="spectrum" data-testid="spectrum" />
}
