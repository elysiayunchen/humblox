import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from '@ui/App'
import { BenchPage } from '@ui/BenchPage'
import { SingPage } from '@ui/SingPage'
import { StudioPage } from '@ui/StudioPage'
import '@ui/styles.css'
import '@ui/studio.css'

/**
 * 产品只有一个界面：工作台。
 *
 * 下面这几个地址还在，但**不出现在任何界面上**——它们是我排查和做评测用的，
 * 用户不需要知道它们存在。曾经在工作台底部挂过「极简模式 / 高级信息」两个链接，
 * 结果变成让人先选「该用哪个」，纯属自找麻烦。
 *
 * - #/sing  → 极简模式（一个按钮，只哼一段）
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
