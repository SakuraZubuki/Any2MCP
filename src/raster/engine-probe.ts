import { crc32, deflateSync } from 'node:zlib'

function number(n: number) {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}
function chunk(tag: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(tag), data])
  return Buffer.concat([number(data.length), body, number(crc32(body))])
}

// A private, deterministic 240 x 108 RGB image. The word TEST is drawn
// from four 5 x 7 bitmaps without a font, package or another application.
export function probePng() {
  const T = [31, 4, 4, 4, 4, 4, 4]
  const E = [31, 16, 16, 30, 16, 16, 31]
  const S = [15, 16, 16, 14, 1, 1, 30]
  const stride = 240 * 3 + 1
  const data = Buffer.alloc(stride * 108, 255)
  for (let y = 0; y < 108; y++) data[y * stride] = 0
  for (const [i, glyph] of [T, E, S, T].entries())
    for (let y = 0; y < 56; y++)
      for (let col = 0; col < 5; col++) {
        if (!(glyph[y >> 3]! & (16 >> col))) continue
        const start = (26 + y) * stride + 1 + (28 + i * 48 + 8 * col) * 3
        data.fill(0, start, start + 24)
      }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([number(240), number(108), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(data)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
