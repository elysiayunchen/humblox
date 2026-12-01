/**
 * 麦克风接入与自检。
 *
 * getUserMedia 的失败方式很多，而 `NotAllowedError`、`OverconstrainedError` 这种
 * 名字对使用者毫无意义。这一层做两件事：把失败原因翻译成能照着做的中文，
 * 以及在用户点按钮之前就先探一遍环境——该失败的地方，别让人白等一次点击。
 */

export interface MicEnv {
  /** 是否安全上下文。非 https 且非 localhost 时，getUserMedia 压根不存在 */
  secureContext: boolean
  /** navigator.mediaDevices.getUserMedia 是否可用 */
  hasApi: boolean
  /** 是否跑在嵌入式 WebView 里。这类宿主默认不弹权限框，getUserMedia 会被静默拒绝 */
  embeddedWebView: boolean
  /** 浏览器记录的麦克风权限状态。不支持查询时为 unknown */
  permission: PermissionState | 'unknown'
  /** 探测到的音频输入设备数。没授权时通常为 0，且设备名是空的 */
  inputCount: number | 'unknown'
  /** 当前录音格式，MediaRecorder 支持的第一个。空字符串表示不支持录音 */
  recorderType: string
}

/** 嵌入式 WebView2（Electron / 桌面客户端的预览面板）会注入 window.chrome.webview。 */
export function isEmbeddedWebView(): boolean {
  const candidate = window as unknown as { chrome?: { webview?: unknown } }
  return typeof candidate.chrome?.webview === 'object' && candidate.chrome.webview !== null
}

function pickRecorderType(): string {
  if (typeof MediaRecorder === 'undefined') return ''
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg']
  for (const type of candidates) {
    if (MediaRecorder.isTypeSupported(type)) return type
  }
  return ''
}

export async function probeMicrophoneEnv(): Promise<MicEnv> {
  const hasApi = typeof navigator.mediaDevices?.getUserMedia === 'function'

  let permission: PermissionState | 'unknown' = 'unknown'
  try {
    const status = await navigator.permissions.query({ name: 'microphone' as PermissionName })
    permission = status.state
  } catch {
    // 部分浏览器不认 microphone 这个 permission 名，忽略即可
  }

  let inputCount: number | 'unknown' = 'unknown'
  try {
    const devices = await navigator.mediaDevices.enumerateDevices()
    inputCount = devices.filter((device) => device.kind === 'audioinput').length
  } catch {
    // 没授权时某些浏览器直接拒绝 enumerateDevices
  }

  return {
    secureContext: window.isSecureContext,
    hasApi,
    embeddedWebView: isEmbeddedWebView(),
    permission,
    inputCount,
    recorderType: pickRecorderType(),
  }
}

/**
 * 请求麦克风。
 *
 * 刻意关掉回声消除、降噪、自动增益：哼唱转谱要的是原始音高，这些处理会
 * 削掉泛音、压平音量包络，还会引入非线性的音高漂移。
 * 设备不接受这些约束时退回到最宽松的请求——能录上比参数好看重要。
 */
export async function openMicrophone(): Promise<MediaStream> {
  if (typeof navigator.mediaDevices?.getUserMedia !== 'function') {
    throw new Error(
      '这个页面拿不到麦克风接口。请用 http://127.0.0.1:5273 或 https 地址打开；如果是在应用内预览面板里，改用系统浏览器。',
    )
  }

  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    })
  } catch (error) {
    if (error instanceof Error && error.name === 'OverconstrainedError') {
      return navigator.mediaDevices.getUserMedia({ audio: true })
    }
    throw error
  }
}

/** 把 getUserMedia 的原始错误翻译成能照着做的中文。 */
export function describeMicError(error: unknown): string {
  if (!(error instanceof Error)) return String(error)

  switch (error.name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return isEmbeddedWebView()
        ? '麦克风权限被拒绝。当前页面跑在应用内预览面板里，它不会弹权限框——把地址复制到系统浏览器（Chrome）里打开。'
        : '麦克风权限被拒绝。点地址栏左侧的图标，把麦克风改成「允许」，然后刷新页面。'
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return '没找到麦克风设备。确认它没被禁用，或者换一个输入设备。'
    case 'NotReadableError':
    case 'TrackStartError':
      return '麦克风被别的程序占用了（会议软件、录音工具、其它浏览器标签都可能）。关掉它们再试。'
    case 'OverconstrainedError':
      return '麦克风不支持请求的参数。已尝试退回默认设置，仍然失败就换一个设备。'
    case 'SecurityError':
      return '页面不是安全上下文，浏览器禁用了麦克风。必须用 http://127.0.0.1 或 https 打开。'
    case 'AbortError':
      return '麦克风启动被中断，再点一次试试。'
    default:
      return `${error.name}：${error.message}`
  }
}
