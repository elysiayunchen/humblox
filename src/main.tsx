import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from '@ui/App'
import { BenchPage } from '@ui/BenchPage'
import { SingPage } from '@ui/SingPage'
import { StudioPage } from '@ui/StudioPage'
import '@ui/styles.css'
import '@ui/studio.css'

/**
 * 四个页面，用 hash 切换：
 * - 默认 → 工作台（多轨时间轴，产品主界面）
 * - #/sing → 极简模式（一个按钮，只想哼一段不想拼的时候用）
 * - #/debug → M0 调试台（指标、设备、自检，排查时才用）
 * - #/bench → 基准集录制
 * 这点规模不值得引路由库。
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
  if (hash === '#/sing') return <SingPage />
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
