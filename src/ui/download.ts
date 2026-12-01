/**
 * 触发浏览器下载。
 *
 * 用 a[download] 而不是 window.open：后者会被拦截器当成弹窗，
 * 而且手机上会跳到播放器而不是存文件。
 */

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  // 立刻 revoke 会让部分浏览器的下载中断，等一会儿再释放
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** 文件名里的日期，形如 2026-12-01 */
export function todayStamp(): string {
  const now = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}
