import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from '@ui/App'
import { BenchPage } from '@ui/BenchPage'
import { StudioPage } from '@ui/StudioPage'
import '@ui/styles.css'
import '@ui/studio.css'

/**
 * 产品只有一个界面：工作台。
 *
 * 录音不再单独占一页——控制台里点「哼一段」，频谱就在按钮下面，
 * 录完的波形也留在控制台下面。原来的 #/sing 只是旧链接的跳板，指回工作台。
 *
 * 下面这几个地址不出现在任何界面上——它们是我排查和做评测用的：
 * - #/debug → 调试台（指标、设备、麦克风自检）
 * - #/bench → 基准集录制
 */
function Root(): React.JSX.Element {
  const [hash, setHash] = useState(() => window.location.hash)

  useEffect(() => {
    const onHashChange = (): void => setHash(window.location.hash)
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  if (hash === '#/bench') return <BenchPage />
  if (hash === '#/debug') return <App />
  return <StudioPage />
}

const rootElement = document.getElementById('root')
if (!rootElement) {
  throw new Error('找不到 #root 挂载点')
}

createRoot(rootElement).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
