import type { Tab } from "./chrome"
import { animate, type Picture } from "./webp"

export type Size = { width: number; height: number }
type Shot = { data: string; at: number }

/** Shortest time between two pictures, about 20 of them a second. */
const STEP = 48
/** How long the end is held before it starts over. */
const END = 2000
const QUALITY = 0.82

/** Record what a tab shows while something runs in it. */
export async function film<Result>(tab: Tab, run: () => Promise<Result>) {
  const shots: Shot[] = []
  const stop = tab.on<{ data: string; metadata: { timestamp: number }; sessionId: number }>(
    "Page.screencastFrame",
    ({ data, metadata, sessionId }) => {
      shots.push({ data, at: metadata.timestamp * 1000 })
      tab.send("Page.screencastFrameAck", { sessionId }).catch(() => {})
    },
  )
  try {
    await tab.send("Page.startScreencast", { format: "jpeg", quality: 92 })
    const result = await run()
    await tab.send("Page.stopScreencast")
    return { shots, result, end: Date.now() }
  } finally {
    stop()
  }
}

/** Runs in an empty tab: keeps the last picture and returns what is different in the next. */
function painter(size: { width: number; height: number }, quality: number) {
  const { width, height } = size
  const canvas = new OffscreenCanvas(width, height)
  const paint = canvas.getContext("2d", { alpha: false, willReadFrequently: true })!
  let last: Uint32Array | null = null
  const load = async (data: string) => {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
    return createImageBitmap(new Blob([bytes]))
  }
  const pack = async (picture: OffscreenCanvas) => {
    const bytes = new Uint8Array(
      await (await picture.convertToBlob({ type: "image/webp", quality })).arrayBuffer(),
    )
    let text = ""
    for (let i = 0; i < bytes.length; i += 8192)
      text += String.fromCharCode(...bytes.subarray(i, i + 8192))
    return btoa(text)
  }
  const next = async (data: string) => {
    const image = await load(data)
    paint.drawImage(image, 0, 0, width, height)
    image.close()
    const now = new Uint32Array(paint.getImageData(0, 0, width, height).data.buffer)
    let [left, top, right, bottom] = [width, height, -1, -1]
    if (last === null) [left, top, right, bottom] = [0, 0, width - 1, height - 1]
    else
      for (let y = 0, i = 0; y < height; y++)
        for (let x = 0; x < width; x++, i++) {
          if (now[i] === last[i]) continue
          if (x < left) left = x
          if (x > right) right = x
          if (y < top) top = y
          bottom = y
        }
    last = now
    if (right < 0) return null
    left -= left % 2
    top -= top % 2
    const part = new OffscreenCanvas(right - left + 1, bottom - top + 1)
    part.getContext("2d", { alpha: false })!.drawImage(canvas, -left, -top)
    return { data: await pack(part), x: left, y: top, width: part.width, height: part.height }
  }
  return { next }
}

/** An animated WebP of a recording, from `start` on. */
export async function develop(
  studio: Tab,
  { shots, start, end }: { shots: Shot[]; start: number; end: number },
  size: Size,
): Promise<Buffer> {
  await studio.run(
    `globalThis.painter = (${painter.toString()})(${JSON.stringify(size)}, ${QUALITY}), 0`,
  )
  const pictures: Picture[] = []
  const list = shots.filter(({ at }) => at >= start)
  // Nothing moved after the start, so the last picture before it is the one to show.
  if (list.length === 0 && shots.length > 0) list.push(shots.at(-1)!)
  let shownAt = -Infinity
  for (const [i, { data, at }] of list.entries()) {
    const until = list[i + 1]?.at ?? end
    const last = i === list.length - 1
    // One that the next replaces at once is skipped.
    if (!last && at - shownAt < STEP && until - at < STEP) {
      const before = pictures.at(-1)
      if (before) before.ms += until - at
      continue
    }
    shownAt = at
    const ms = until - at + (last ? END : 0)
    const found = await studio.run<(Omit<Picture, "data" | "ms"> & { data: string }) | null>(
      `painter.next(${JSON.stringify(data)})`,
    )
    if (found) pictures.push({ ...found, data: Buffer.from(found.data, "base64"), ms })
    else if (pictures.length > 0) pictures.at(-1)!.ms += ms
  }
  return animate(pictures, size.width, size.height)
}
