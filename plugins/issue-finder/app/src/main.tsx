// Define the Tailwind and SDK layers before individual component styles.
import './panel.css'
import { IconButton } from './ui'
import { Button } from '@openai/apps-sdk-ui/components/Button'
import { AppsSDKUIProvider } from '@openai/apps-sdk-ui/components/AppsSDKUIProvider'
import { LoadingIndicator } from '@openai/apps-sdk-ui/components/Indicator'
import { createRoot } from 'react-dom/client'
import {
  ArrowLeft,
  History,
  Expand,
  Collapse,
  Plus,
  Reload,
  MagnifyingGlassSearch,
  X,
} from '@openai/apps-sdk-ui/components/Icon'
import { Context } from './common'
import { Home } from './Home'
import { Timeline } from './Timeline'
import { usePanel } from './usePanel'

function App() {
  const ui = usePanel()
  const { state, host, screen, navigate } = ui
  const busy = ui.sending || ui.syncing
  return (
    <Context.Provider value={ui}>
      <main className={host.full ? 'app fullscreen' : 'app'}>
        <header>
          <div className="row wrap">
            {screen === 'history' ? (
              <IconButton title="返回" onClick={() => navigate(state ? 'task' : 'home')}>
                <ArrowLeft />
              </IconButton>
            ) : (
              <MagnifyingGlassSearch width={18} height={18} />
            )}
            <strong>{screen === 'history' ? '历史记录' : 'Issue Finder'}</strong>
            <div className="actions">
              {screen !== 'home' && !ui.readOnly && (
                <IconButton title="新建搜索" disabled={ui.sending} onClick={() => navigate('home')}>
                  <Plus />
                </IconButton>
              )}
              {screen !== 'history' && (
                <IconButton
                  title="历史记录"
                  disabled={!ui.ready || ui.sending}
                  onClick={() => navigate('history')}
                >
                  <History />
                </IconButton>
              )}
              <IconButton title="刷新" disabled={!ui.ready || busy} onClick={() => void ui.refresh()}>
                <Reload className={ui.syncing ? 'animate-spin' : ''} />
              </IconButton>
              {host.canExpand && (
                <IconButton onClick={ui.toggleSize} title={host.full ? '退出全屏' : '全屏'}>
                  {host.full ? <Collapse /> : <Expand />}
                </IconButton>
              )}
            </div>
          </div>
        </header>
        {ui.error && (
          <div role="alert" className="banner warn wrap">
            <span>{ui.error}</span>
            {ui.retry && (
              <Button color="secondary" variant="ghost" size="xs" onClick={ui.retry}>
                重连并核对请求
              </Button>
            )}
            <IconButton title="关闭提示" className="ml-auto" onClick={ui.clearError}>
              <X />
            </IconButton>
          </div>
        )}
        {ui.offline && <div className="banner wrap warn">连接暂时中断，正在从本地记录恢复…</div>}
        {ui.notice && (
          <div role="status" className="banner wrap">
            {ui.notice}
          </div>
        )}
        {!ui.ready && !ui.error && (
          <div className="empty">
            <LoadingIndicator size={17} />
            <p>正在连接 Issue Finder…</p>
          </div>
        )}
        {ui.ready &&
          (screen === 'task' && state ? (
            <Timeline key={state.view.meta.id} />
          ) : (
            <div className="scroll">
              <Home key={screen} />
            </div>
          ))}
      </main>
    </Context.Provider>
  )
}
createRoot(document.getElementById('root')!).render(
  <AppsSDKUIProvider linkComponent="a">
    <App />
  </AppsSDKUIProvider>,
)
