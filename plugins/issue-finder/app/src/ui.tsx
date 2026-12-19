import { Badge, type BadgeProps } from '@openai/apps-sdk-ui/components/Badge'
import { Button, type ButtonProps } from '@openai/apps-sdk-ui/components/Button'
import { Tooltip } from '@openai/apps-sdk-ui/components/Tooltip'
import { LoadingIndicator } from '@openai/apps-sdk-ui/components/Indicator'
import { displayPhase } from './protocol'

export function IconButton({ title, 'aria-label': name, ...props }: Omit<ButtonProps, 'color'>) {
  const text = name ?? title
  return (
    <Tooltip content={title ?? text} compact openDelay={350}>
      <Button color="secondary" size="sm" variant="ghost" uniform aria-label={text} {...props} />
    </Tooltip>
  )
}

function tone(phase: string): BadgeProps['color'] {
  if (['succeeded', 'posted', 'passed', 'completed', 'prepared'].includes(phase)) return 'success'
  if (['failed', 'blocked', 'disconnected', 'rejected'].includes(phase)) return 'danger'
  if (
    ['proposed', 'needs_user', 'review', 'needs_input', 'partial', 'unconfirmed', 'retrying'].includes(phase)
  )
    return 'warning'
  if (['running', 'starting', 'evaluating', 'reconnecting'].includes(phase)) return 'info'
  return 'secondary'
}

export function Status({
  phase,
  busy = false,
  prefix,
  historical,
}: {
  phase: string
  busy?: boolean
  prefix?: string
  historical?: boolean
}) {
  return (
    <Badge
      className="tag shrink-0"
      color={historical ? 'secondary' : busy ? 'info' : tone(phase)}
      size="sm"
      variant="soft"
    >
      {busy && !historical && <LoadingIndicator size={12} />}
      {historical ? '回放 · ' : prefix && prefix + ' · '}
      {busy ? '处理中' : displayPhase(phase)}
    </Badge>
  )
}
