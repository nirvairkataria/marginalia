/// <reference lib="webworker" />
/**
 * R (webR). Downloaded from the npm CDN the first time R runs (about 19 MB,
 * plus base packages as they're used), then cached. Plots appear in the output.
 * More packages: webr::install("ggplot2").
 */
import { base64, post, serial, type WorkerIn } from './protocol'

const PKG = 'webr@0.6.1/dist/'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let webR: Promise<any> | null = null

function load(cdn: string) {
  webR ??= (async () => {
    post({ type: 'status', text: 'Downloading R (about 20–40 MB, first time only)…' })
    const { WebR, ChannelType } = await import(/* @vite-ignore */ cdn + PKG + 'webr.js')
    const r = new WebR({ baseUrl: cdn + PKG, channelType: ChannelType.PostMessage })
    await r.init()
    post({ type: 'status', text: '' })
    return r
  })()
  webR.catch(() => (webR = null))
  return webR
}

async function png(img: ImageBitmap): Promise<string> {
  const c = new OffscreenCanvas(img.width, img.height)
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, c.width, c.height)
  ctx.drawImage(img, 0, 0)
  const blob = await c.convertToBlob({ type: 'image/png' })
  return base64(new Uint8Array(await blob.arrayBuffer()))
}

serial(async ({ id, code, cdn }: WorkerIn) => {
  const r = await load(cdn)
  const shelter = await new r.Shelter()
  try {
    const cap = await shelter.captureR(code, { withAutoprint: true, captureStreams: true, captureConditions: false, captureGraphics: { width: 640, height: 440 } })
    for (const o of cap.output as { type: string; data: unknown }[]) {
      if (o.type === 'stdout' || o.type === 'stderr') post({ type: 'stream', id, stream: o.type, text: String(o.data) + '\n' })
    }
    for (const img of cap.images as ImageBitmap[]) post({ type: 'image', id, data: await png(img) })
  } finally {
    shelter.purge()
  }
})
