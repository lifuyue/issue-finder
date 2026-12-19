import type { Page } from '@playwright/test'

// These controls belong to the sandbox host and are never bundled in the widget.
export async function toolbar(page: Page, appServer: boolean) {
  await page.evaluate((server) => {
    const iframe = document.querySelector('iframe')!
    const style = document.createElement('style')
    style.textContent = [
      'body{margin:0;display:flex;align-items:center;flex-direction:column;height:100dvh;font:13px system-ui;background:#eaebed;color:#45505e}',
      'nav{display:flex;gap:4px;flex-wrap:wrap;align-items:center;padding:8px;}',
      'strong{margin-right:12px;font-weight:550}',
      'button{font:inherit;border:none;border-radius:6px;background:transparent;color:inherit;padding:5px 10px;cursor:pointer}',
      'button:hover,button[aria-pressed="true"]{background:#80869029}',
      'iframe{border:0;flex:1;min-height:0;width:min(400px,100%);box-shadow:0 0 0 1px #80869035}',
      'body.dark{background:#141518;color:#cfd4dc}',
    ].join('')
    document.head.appendChild(style)
    document.title = 'Issue Finder · 本地沙盒'
    const nav = document.createElement('nav')
    const title = document.createElement('strong')
    title.textContent = (server ? 'App Server' : 'Rust CLI') + ' / 模拟 GitHub、AI 与 Worker'
    nav.append(title)
    const tell = (params: object) =>
      iframe.contentWindow?.postMessage(
        { jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params },
        '*',
      )
    const button = (name: string, action: (button: HTMLButtonElement) => void) => {
      const b = document.createElement('button')
      b.textContent = name
      b.onclick = () => action(b)
      nav.append(b)
      return b
    }
    const widths = ['320', '400', '铺满'].map((width) =>
      button(width, (b) => {
        iframe.style.width = width === '铺满' ? '100%' : 'min(' + width + 'px,100%)'
        for (const el of widths) el.setAttribute('aria-pressed', String(b === el))
        iframe.dataset.mode = width === '铺满' ? 'fullscreen' : 'inline'
        tell({ displayMode: iframe.dataset.mode })
      }),
    )
    widths[1].setAttribute('aria-pressed', 'true')
    button('深色', (b) => {
      const dark = document.body.classList.toggle('dark')
      b.textContent = dark ? '浅色' : '深色'
      tell({ theme: dark ? 'dark' : 'light' })
    })
    const log = document.createElement('pre')
    log.hidden = true
    log.style.cssText =
      'position:absolute;z-index:1;right:12px;top:42px;background:#25262a;color:white;max-height:60vh;overflow:auto;padding:12px 15px;border-radius:9px;font:12px/1.8 monospace;max-width:85vw;white-space:pre-wrap'
    const history: string[] = []
    const counter = button('接口', (b) => {
      log.hidden = !log.hidden
      b.setAttribute('aria-pressed', String(!log.hidden))
    })
    window.addEventListener('panel-call', (event) => {
      const { method, name, op, mode } = (event as CustomEvent).detail
      if (method === 'ui/request-display-mode') widths[mode === 'fullscreen' ? 2 : 1].click()
      if (method.startsWith('ui/notifications/')) return
      if (method === 'ui/message' || method === 'ui/update-model-context' || method === 'ui/open-link') {
        log.hidden = false
        counter.setAttribute('aria-pressed', 'true')
      }
      // Keep only method names, no prompts, panel credentials or payloads.
      history.unshift([new Date().toLocaleTimeString(), name || method, op].filter(Boolean).join('  '))
      log.textContent = '本地拦截 · 消息与链接均不发出\n' + history.slice(0, 50).join('\n')
      counter.textContent = '接口 ' + history.length
    })
    button('重连', async (b) => {
      b.disabled = true
      try {
        log.hidden = true
        await (window as unknown as { reconnect: () => Promise<void> }).reconnect()
      } catch (e) {
        log.textContent = String(e)
        log.hidden = false
      } finally {
        b.disabled = false
      }
    })
    document.body.prepend(nav, log)
    new ResizeObserver(() =>
      tell({ containerDimensions: { height: iframe.clientHeight, width: iframe.clientWidth } }),
    ).observe(iframe)
  }, appServer)
}
