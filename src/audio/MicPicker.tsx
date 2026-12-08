import { useEffect, useRef, useState } from 'react'
import { updateSettings, useSettings } from '../lib/settings'
import { micConstraints } from './recordings'

/**
 * Which microphone records (Settings → Audio recording, and the 🎙 panel).
 * Devices only have names once the app may use the microphone, so until then
 * there's a button to allow it. "Test" shows a live level meter.
 */

/** Microphones ("default" and "communications" are Windows' aliases for devices that are listed too). */
async function listMicrophones(): Promise<MediaDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return []
  const all = await navigator.mediaDevices.enumerateDevices()
  return all.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications')
}

function useMicrophones(): [MediaDeviceInfo[], () => Promise<void>] {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const refresh = () => listMicrophones().then(setDevices)
  useEffect(() => {
    const update = () => listMicrophones().then(setDevices)
    void update()
    const md = navigator.mediaDevices
    md?.addEventListener?.('devicechange', update)
    return () => md?.removeEventListener?.('devicechange', update)
  }, [])
  return [devices, refresh]
}

export function MicPicker({ compact = false }: { compact?: boolean }) {
  const { microphone } = useSettings()
  const [devices, refresh] = useMicrophones()
  const [level, setLevel] = useState<number | null>(null)
  const [error, setError] = useState('')
  const stopTest = useRef<(() => void) | null>(null)
  const named = devices.some((d) => d.label)
  const connected = !microphone || devices.some((d) => d.deviceId === microphone.id || (d.label && d.label === microphone.label))

  useEffect(() => () => stopTest.current?.(), [])

  const allow = async () => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true })
      s.getTracks().forEach((t) => t.stop())
      setError('')
      await refresh()
    } catch {
      setError('Microphone access was refused (allow it in the app or browser settings).')
    }
  }

  const test = async () => {
    if (stopTest.current) return stopTest.current()
    try {
      const { audio } = await micConstraints()
      const stream = await navigator.mediaDevices.getUserMedia({ audio })
      await refresh()
      const ctx = new AudioContext()
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 1024
      ctx.createMediaStreamSource(stream).connect(analyser)
      const buf = new Float32Array(analyser.fftSize)
      let frame = 0
      const loop = () => {
        analyser.getFloatTimeDomainData(buf)
        let sum = 0
        for (const v of buf) sum += v * v
        // RMS → a 0–1 meter on a loudness-like scale (-60 dB … 0 dB).
        const db = 20 * Math.log10(Math.sqrt(sum / buf.length) || 1e-6)
        setLevel(Math.max(0, Math.min(1, (db + 60) / 60)))
        frame = requestAnimationFrame(loop)
      }
      loop()
      const stopAfter = window.setTimeout(() => stopTest.current?.(), 20000)
      stopTest.current = () => {
        cancelAnimationFrame(frame)
        window.clearTimeout(stopAfter)
        stream.getTracks().forEach((t) => t.stop())
        void ctx.close()
        stopTest.current = null
        setLevel(null)
      }
      setError('')
    } catch {
      setError('Can’t open that microphone.')
    }
  }

  const choose = (id: string) => {
    const d = devices.find((x) => x.deviceId === id)
    stopTest.current?.()
    updateSettings({ microphone: d ? { id: d.deviceId, label: d.label } : null })
  }

  if (!navigator.mediaDevices?.enumerateDevices) return null
  const value = microphone && connected ? (devices.find((d) => d.deviceId === microphone.id || d.label === microphone.label)?.deviceId ?? '') : microphone ? 'missing' : ''

  return (
    <div className={`mic-picker${compact ? ' compact' : ''}`}>
      <select value={value} onChange={(e) => choose(e.target.value)} aria-label="Microphone" disabled={!named && !microphone}>
        <option value="">{compact ? 'Mic: system default' : 'System default'}</option>
        {devices.map((d, i) => (
          <option key={d.deviceId || i} value={d.deviceId}>
            {compact ? 'Mic: ' : ''}
            {d.label || `Microphone ${i + 1}`}
          </option>
        ))}
        {microphone && !connected && (
          <option value="missing" disabled>
            {microphone.label} (not connected: the default records)
          </option>
        )}
      </select>
      {!named ? (
        <button type="button" className="ink-sel-btn" onClick={allow} title="The microphones' names show once the app may use the microphone">
          Show microphones
        </button>
      ) : (
        !compact && (
          <button type="button" className={`ink-sel-btn${level !== null ? ' active' : ''}`} onClick={test}>
            {level !== null ? 'Stop test' : 'Test'}
          </button>
        )
      )}
      {level !== null && (
        <span className="mic-level" role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={1} aria-valuenow={level}>
          <span style={{ width: `${Math.round(level * 100)}%` }} />
        </span>
      )}
      {error && <span className="rec-error">{error}</span>}
    </div>
  )
}
