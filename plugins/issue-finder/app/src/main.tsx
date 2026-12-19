import { createRoot } from 'react-dom/client'
import {
  ArrowLeft,
  History,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Plus,
  RefreshCw,
  ScanSearch,
  X,
} from 'lucide-react'
import { Context } from './common'
import { Home } from './Home'
import { Timeline } from './Timeline'
import { usePanel } from './usePanel'
import './panel.css'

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
              <button className="icon" title="返回" onClick={() => navigate(state ? 'task' : 'home')}>
                <ArrowLeft />
              </button>
            ) : (
              <ScanSearch size={18} />
            )}
            <strong>{screen === 'history' ? '历史记录' : 'Issue Finder'}</strong>
            <div className="push inline">
              {screen !== 'home' && (
                <button
                  title="新建搜索"
                  className="icon"
                  disabled={ui.sending}
                  onClick={() => navigate('home')}
                >
                  <Plus />
                </button>
              )}
              {screen !== 'history' && (
                <button
                  title="历史记录"
                  className="icon"
                  disabled={!ui.ready || ui.sending}
                  onClick={() => navigate('history')}
                >
                  <History />
                </button>
              )}
              <button
                title="刷新"
                className="icon"
                disabled={!ui.ready || busy}
                onClick={() => void ui.refresh()}
              >
                <RefreshCw className={ui.syncing ? 'spin' : ''} />
              </button>
              {host.canExpand && (
                <button className="icon" onClick={ui.toggleSize} title={host.full ? '退出全屏' : '全屏'}>
                  {host.full ? <Minimize2 /> : <Maximize2 />}
                </button>
              )}
            </div>
          </div>
        </header>
        {ui.error && (
          <div role="alert" className="banner warn wrap">
            <span>{ui.error}</span>
            {ui.retry && (
              <button className="link" onClick={ui.retry}>
                重连并核对请求
              </button>
            )}
            <button title="关闭提示" className="icon push" onClick={ui.clearError}>
              <X />
            </button>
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
            <LoaderCircle className="spin" size={17} />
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
createRoot(document.getElementById('root')!).render(<App />)
