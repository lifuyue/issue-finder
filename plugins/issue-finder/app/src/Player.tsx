import { ChevronLeft, ChevronRight, Pause, Play, X } from '@openai/apps-sdk-ui/components/Icon'
import { Slider } from '@openai/apps-sdk-ui/components/Slider'
import { LoadingIndicator } from '@openai/apps-sdk-ui/components/Indicator'
import { IconButton } from './ui'
import { useUI } from './common'
import { time } from './protocol'

export function Player() {
  const { frames, position, setPosition, playing, setPlaying, toggleReplay } = useUI()
  if (!frames) return null
  const count = frames.length
  if (!count) return <LoadingIndicator aria-label="读取历史事件" size={16} />
  const move = (to: number) => {
    setPlaying(false)
    setPosition(to)
  }
  return (
    <div
      className="flex items-center gap-1 rounded-xl bg-surface-secondary p-2"
      role="group"
      aria-label="历史回放"
    >
      <IconButton title="上一帧" disabled={position <= 1} onClick={() => move(position - 1)}>
        <ChevronLeft />
      </IconButton>
      <IconButton
        title={playing ? '暂停' : '播放'}
        onClick={() => {
          if (position === count) setPosition(1)
          setPlaying(!playing)
        }}
      >
        {playing ? <Pause /> : <Play />}
      </IconButton>
      <IconButton title="下一帧" disabled={position === count} onClick={() => move(position + 1)}>
        <ChevronRight />
      </IconButton>
      {count > 1 ? (
        <Slider
          min={1}
          max={count}
          step={1}
          value={position}
          onChange={move}
          className="min-w-0 flex-1"
          label={<small>{time(frames[position - 1]?.at)}</small>}
          unit={' / ' + count}
          ref={(el) => {
            el?.querySelector('[role="slider"]')?.setAttribute('aria-label', '回放进度')
          }}
        />
      ) : (
        <small className="ml-auto">1 / 1</small>
      )}
      <IconButton title="退出回放" onClick={toggleReplay}>
        <X />
      </IconButton>
    </div>
  )
}
