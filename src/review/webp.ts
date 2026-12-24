/** A picture that covers a part of the animation, shown for a time. */
export type Picture = {
  data: Buffer
  x: number
  y: number
  width: number
  height: number
  ms: number
}

const MAX_MS = 0xffffff

const u24 = (value: number) => {
  const bytes = Buffer.alloc(3)
  bytes.writeUIntLE(value, 0, 3)
  return bytes
}

function chunk(name: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.write(name, 0, "latin1")
  head.writeUInt32LE(body.length, 4)
  // Chunks begin at even places.
  return Buffer.concat([head, body, Buffer.alloc(body.length % 2)])
}

/** The image data of a still WebP, without the parts that describe the file. */
function imageOf(file: Buffer): Buffer {
  if (file.toString("latin1", 0, 4) !== "RIFF" || file.toString("latin1", 8, 12) !== "WEBP")
    throw new Error("Not a WebP picture")
  const parts: Buffer[] = []
  for (let at = 12; at + 8 <= file.length;) {
    const size = file.readUInt32LE(at + 4)
    const end = at + 8 + size + (size % 2)
    if (["ALPH", "VP8 ", "VP8L"].includes(file.toString("latin1", at, at + 4)))
      parts.push(file.subarray(at, end))
    at = end
  }
  return Buffer.concat(parts)
}

/** Joins still pictures into one animated WebP that repeats forever. `x` and `y` must be even. */
export function animate(pictures: Picture[], width: number, height: number): Buffer {
  const ANIMATED = 0x02
  const frames = pictures.map((picture) =>
    chunk(
      "ANMF",
      Buffer.concat([
        u24(picture.x / 2),
        u24(picture.y / 2),
        u24(picture.width - 1),
        u24(picture.height - 1),
        u24(Math.min(MAX_MS, Math.max(1, Math.round(picture.ms)))),
        // Drawn over the picture before, without blending.
        Buffer.from([0x02]),
        imageOf(picture.data),
      ]),
    ),
  )
  const body = Buffer.concat([
    Buffer.from("WEBP", "latin1"),
    chunk(
      "VP8X",
      Buffer.concat([Buffer.from([ANIMATED, 0, 0, 0]), u24(width - 1), u24(height - 1)]),
    ),
    chunk("ANIM", Buffer.from([255, 255, 255, 255, 0, 0])),
    ...frames,
  ])
  return chunk("RIFF", body)
}
