import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from '@ui/App'
import { BenchPage } from '@ui/BenchPage'
import '@ui/styles.css'

/**
 * 两个页面，用 hash 切换：#/bench 是基准集录制，其余是 M0 验证台。
 * 这点规模不值得引路由库。
 */
function Root(): React.JSX.Element {
  const [hash, setHash] = useState(() => window.location.hash)

  useEffect(() => {
    const onHashChange = (): void => setHash(window.location.hash)
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  return hash === '#/bench' ? <BenchPage /> : <App />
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
