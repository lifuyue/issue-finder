import { useCallback, useEffect, useRef, useState } from 'react'
import * as bridge from './bridge'
import {
  apply,
  firstFrame,
  label,
  live,
  replay,
  snapshot,
  type Data,
  type Frame,
  type PanelData,
  type State,
} from './protocol'

type Screen = 'home' | 'history' | 'task'
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
export function usePanel() {
  const [screen, setScreen] = useState<Screen>('home')
  const [state, setState] = useState<State>()
  const [history, setHistory] = useState<PanelData>({})
  const [host, setHost] = useState(bridge.baseHost)
  const [ready, setReady] = useState(false)
  const [initial, setInitial] = useState<Data>({})
  const [focus, setFocus] = useState('')
  const [decisionProvider, setDecisionProvider] = useState('')
  const [readOnly, setReadOnly] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [playing, setPlaying] = useState(false)
  const [frames, setFrames] = useState<Frame[]>()
  const [position, setPosition] = useState(0)
  const [retry, setRetry] = useState<Data>()
  const [offline, setOffline] = useState(false)
  const version = useRef(0)
  const inFlight = useRef(false)
  const notify = useCallback((e: unknown) => setError(message(e)), [])
  const [catchingUp, setCatchingUp] = useState(false)

  function display(batch: PanelData) {
    const next = snapshot(batch)
    setCatchingUp(!!batch.catchingUp)
    setState(next)
    setScreen('task')
    setOffline(false)
    setReady(true)
    void bridge.remember(next.view.meta.id).catch(notify)
  }

  function reset() {
    version.current++
    setError('')
    setNotice('')
    setRetry(undefined)
    setPlaying(false)
    setFrames(undefined)
    setPosition(0)
    setSyncing(false)
    setOffline(false)
    setFocus('')
  }

  async function loadHistory(offset = 0) {
    const generation = version.current
    setSyncing(true)
    try {
      const data = await bridge.sync({ history: true, offset })
      if (generation !== version.current) return
      if (offset)
        setHistory((old) => ({
          ...old,
          history: [...(old.history ?? []), ...(data.history ?? [])],
          nextOffset: data.nextOffset,
        }))
      else setHistory(data)
    } catch (error) {
      if (generation === version.current) notify(error)
    } finally {
      if (generation === version.current) setSyncing(false)
    }
  }

  function navigate(to: Screen) {
    reset()
    setScreen(to)
    if (to === 'home') {
      setInitial({})
      setState(undefined)
      void bridge.remember('').catch(notify)
    }
    if (to !== 'task') void loadHistory()
  }

  async function open(args: Data) {
    reset()
    const generation = version.current
    setSyncing(true)
    try {
      const result = await bridge.sync(args)
      if (generation === version.current) display(result)
    } catch (e) {
      if (generation === version.current) notify(e)
    } finally {
      if (generation === version.current) setSyncing(false)
    }
  }

  async function submit(args: Data, again?: Data) {
    if (readOnly || inFlight.current || frames || (screen === 'task' && state?.view.meta.busy)) return
    const generation = ++version.current
    const m = screen === 'task' ? state?.view.meta : undefined
    const request = again ?? {
      ...args,
      requestId: crypto.randomUUID(),
      ...(m ? { workflowId: m.id, version: m.version } : {}),
    }
    inFlight.current = true
    setSending(true)
    setError('')
    setFocus('')
    setRetry(undefined)
    try {
      const batch = await bridge.gesture(request)
      if (generation !== version.current) return
      display(batch)
    } catch (error) {
      if (generation !== version.current) return
      const msg = message(error)
      if (/timeout|timed out|connection|closed/i.test(msg)) setRetry(request)
      if (m && /stale|refresh|reopen/i.test(msg)) {
        try {
          const newer = await bridge.sync({ workflowId: m.id })
          if (generation === version.current) display(newer)
        } catch {
          setOffline(true)
        }
        setError('任务状态已变化。请核对最新记录后再操作。')
      } else notify(error)
    } finally {
      inFlight.current = false
      setSending(false)
      setSyncing(false)
    }
  }

  useEffect(() => {
    bridge.connect(
      (data) => {
        reset()
        const input = data.initial ?? {}
        setInitial(input)
        setReady(true)
        setDecisionProvider(data.capabilities?.decisions ? label(data.capabilities.decisionProvider) : '')
        setReadOnly(!!data.capabilities?.readOnly)
        if (data.history) setHistory(data)
        if (data.snapshot) {
          display(data)
          setFocus(label(input.nodeId, label(input.view)))
          if (input.view === 'replay') void readFrames(snapshot(data), label(input.nodeId))
        } else if (input.view === 'history') setScreen('history')
        else if (bridge.savedFlow() && !Object.keys(input).length)
          void open({ workflowId: bridge.savedFlow() })
        else setScreen('home')
      },
      setHost,
      notify,
    )
  }, [notify])

  useEffect(() => {
    if (!state || screen !== 'task' || frames || sending) return
    const generation = version.current
    let stopped = false
    let reading = false
    let delay = 0
    let timer: number
    const poll = async () => {
      if (reading || stopped || generation !== version.current) return
      reading = true
      try {
        const batch = await bridge.sync({ workflowId: state.view.meta.id, after: state.cursor })
        if (stopped || generation !== version.current) return
        const next = apply(state, batch)
        setCatchingUp(!!batch.catchingUp || next.cursor < (batch.end ?? 0))
        setOffline(false)
        delay = 0
        if (next !== state) {
          setState(next)
          return
        }
      } catch {
        if (stopped || generation !== version.current) return
        setOffline(true)
        // Recover from a dropped page or a server restart with a fresh snapshot.
        try {
          const data = await bridge.sync({ workflowId: state.view.meta.id })
          if (!stopped && generation === version.current) {
            display(data)
            return
          }
        } catch {
          delay = Math.min(delay ? delay * 2 : 1500, 15000)
        }
      } finally {
        reading = false
      }
      if (!stopped && generation === version.current) schedule()
    }
    const schedule = () => {
      const m = state.view.meta
      if (
        delay ||
        catchingUp ||
        live(m) ||
        ['review', 'reviewed', 'proposed', 'approved', 'unconfirmed', 'disconnected'].includes(m.phase)
      ) {
        timer = window.setTimeout(
          poll,
          delay || (catchingUp ? 20 : document.hidden ? 4800 : live(m) ? 450 : 3500),
        )
      }
    }
    const wake = () => {
      if (!document.hidden) {
        clearTimeout(timer)
        void poll()
      }
    }
    schedule()
    document.addEventListener('visibilitychange', wake)
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [state, screen, frames, sending, catchingUp])

  async function readFrames(current: State, nodeId?: string) {
    reset()
    const generation = version.current
    const id = current.view.meta.id
    setSyncing(true)
    setFrames([])
    try {
      const list: Frame[] = []
      while (list.length < current.cursor) {
        const batch = await bridge.sync({
          workflowId: id,
          after: list.length,
          through: current.cursor,
          replay: true,
        })
        if (generation !== version.current) return
        if (!batch.frames?.length || batch.workflowId !== id || batch.frames[0].cursor !== list.length + 1)
          throw Error('历史记录不完整')
        list.push(...batch.frames)
      }
      // Check the cursor chain before exposing the slider. A corrupt page
      // should leave the last good live snapshot usable.
      const end = replay(list, list.length)
      if (end?.view.meta.id !== id || end.cursor !== current.cursor || list.length !== current.cursor)
        throw Error('历史记录不完整')
      const start = nodeId ? firstFrame(list, nodeId) : 1
      setFrames(list)
      setPosition(start)
    } catch (e) {
      if (generation === version.current) {
        setFrames(undefined)
        notify(e)
      }
    } finally {
      if (generation === version.current) setSyncing(false)
    }
  }

  useEffect(() => {
    if (!playing || !frames) return
    if (position >= frames.length) {
      setPlaying(false)
      return
    }
    const ms = Math.max(220, Math.min(1800, frames[position].at - frames[position - 1].at))
    const id = window.setTimeout(() => setPosition(position + 1), ms)
    return () => clearTimeout(id)
  }, [playing, frames, position])

  useEffect(() => {
    if (!notice) return
    const id = window.setTimeout(() => setNotice(''), 3200)
    return () => clearTimeout(id)
  }, [notice])

  function refresh() {
    if (screen === 'task' && state) return open({ workflowId: state.view.meta.id })
    setError('')
    return loadHistory()
  }

  function replayAt(nodeId: string) {
    if (!state || syncing || sending) return
    if (!frames) return readFrames(state, nodeId)
    setPlaying(false)
    try {
      setPosition(firstFrame(frames, nodeId))
    } catch (e) {
      notify(e)
    }
  }

  return {
    host,
    history,
    decisionProvider,
    readOnly,
    state,
    screen,
    initial,
    focus,
    ready,
    offline,
    syncing,
    sending,
    error,
    notice,
    frames,
    position,
    playing,
    setPlaying,
    setPosition,
    catchingUp,
    retry: retry ? () => void submit({}, retry) : undefined,
    submit,
    navigate,
    open,
    loadHistory,
    refresh,
    notify,
    setNotice,
    clearError: () => setError(''),
    replayAt,
    toggleReplay: () => state && (frames ? refresh() : readFrames(state)),
    toggleSize: () =>
      void bridge
        .expand(!host.full)
        .then((mode) => setHost({ ...host, full: mode === 'fullscreen' }))
        .catch(notify),
  }
}

export type Controller = ReturnType<typeof usePanel>
