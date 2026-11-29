import { useLiveState } from './live'
import type { LiveProvider } from './provider'

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('') || '?'

/** Top-right pill on a shared note: connection status and who else is here. */
export function LivePresence({ provider, onClick }: { provider: LiveProvider | null; onClick?: () => void }) {
  const live = useLiveState(provider)
  // While offline, who else is "here" isn't known.
  const s = live.status === 'online' ? live : { ...live, peers: [] }
  const status = !provider ? 'connecting' : s.status
  const label =
    status === 'online'
      ? s.peers.length
        ? `${s.peers.length + 1} here`
        : 'Live'
      : status === 'connecting'
        ? 'Connecting…'
        : status === 'error'
          ? 'Not shared'
          : 'Offline'
  const title =
    status === 'online'
      ? `Shared live${s.canWrite ? '' : ' (view only)'}${s.peers.length ? `: ${s.peers.map((p) => p.name).join(', ')}` : ''}`
      : status === 'offline'
        ? 'Offline: your edits are kept and sent when you reconnect'
        : s.error || 'Connecting to the relay…'
  const Tag = onClick ? 'button' : 'div'
  return (
    <Tag className="live-presence" onClick={onClick} title={title}>
      <span className={`live-dot ${status}`} aria-hidden />
      {s.peers.length > 0 && (
        <span className="live-avatars">
          {s.peers.slice(0, 4).map((p) => (
            <span key={p.clientId} className="live-avatar" style={{ background: p.color }} title={p.name}>
              {initials(p.name)}
            </span>
          ))}
        </span>
      )}
      <span>{label}</span>
    </Tag>
  )
}
