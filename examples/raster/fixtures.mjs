import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'

// A small set of original strokes. Digits are drawn in a 40 by 64 box.
const arc = (cx, cy, rx, ry, start = 0, end = 360) =>
  Array.from({ length: 41 }, (_, i) => {
    const t = ((start + ((end - start) * i) / 40) * Math.PI) / 180
    return [cx + rx * Math.cos(t), cy + ry * Math.sin(t)]
  })
const six = [...arc(20, 27, 19, 27, 318, 180), [1, 44], ...arc(20, 45, 19, 19, 180, 540)]
const digits = [
  [arc(20, 32, 19, 32)],
  [
    [
      [6, 13],
      [21, 0],
      [21, 64],
    ],
    [
      [5, 64],
      [37, 64],
    ],
  ],
  [[...arc(19, 17, 18, 17, 190, 402), [1, 64], [40, 64]]],
  [[...arc(18, 15, 17, 15, 202, 450), ...arc(19, 47, 20, 17, -90, 154)]],
  [
    [
      [30, 64],
      [30, 0],
      [0, 44],
      [40, 44],
    ],
  ],
  [[[36, 0], [5, 0], [2, 29], ...arc(19, 43, 20, 21, 214, 504)]],
  [six],
  [
    [
      [0, 0],
      [40, 0],
      [11, 64],
    ],
  ],
  [arc(20, 15, 16, 15), arc(20, 47, 19, 17)],
  [six.map(([x, y]) => [40 - x, 64 - y])],
]

function bitmap(text, width, height) {
  // A zero filter byte starts each scanline. The pixels are 8-bit grayscale.
  const stride = width + 1
  const image = Buffer.alloc(stride * height, 255)
  for (let y = 0; y < height; y++) image[y * stride] = 0
  const cy = height / 2 - 32
  for (const [i, n] of [...text].entries()) {
    const cx = width / 2 - 20 + (i - (text.length - 1) / 2) * 60
    for (const path of digits[Number(n)]) {
      for (let j = 1; j < path.length; j++) {
        const [a, b] = path[j - 1],
          [c, d] = path[j]
        const dx = c - a,
          dy = d - b
        const length2 = dx * dx + dy * dy
        if (!length2) continue
        for (let y = Math.floor(Math.min(b, d)) - 5; y <= Math.ceil(Math.max(b, d)) + 5; y++) {
          for (let x = Math.floor(Math.min(a, c)) - 5; x <= Math.ceil(Math.max(a, c)) + 5; x++) {
            const t = Math.max(0, Math.min(1, ((x - a) * dx + (y - b) * dy) / length2))
            const distance = Math.hypot(x - a - dx * t, y - b - dy * t)
            const k = (cy + y) * stride + cx + x + 1
            image[k] = Math.min(image[k], Math.round(255 * Math.max(0, distance - 4)))
          }
        }
      }
    }
  }
  return image
}

function chunk(type, bytes) {
  const result = Buffer.alloc(12 + bytes.length)
  result.writeUInt32BE(bytes.length)
  result.write(type, 4, 'ascii')
  bytes.copy(result, 8)
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4)
  return result
}
export function png(text, width, height) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(bitmap(text, width, height))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const labels = [
  ['3817', 284, 116],
  ['6429', 300, 128],
  ['3642', 268, 134],
  ['8192', 292, 114],
  ['4365', 320, 146],
  ['2851', 278, 124],
  ['8927', 312, 138],
  ['9276', 298, 118],
]

export async function fixtures(root) {
  const records = []
  const save = (name, data) => writeFile(join(root, name), data, { flag: 'wx', mode: 0o600 })
  for (const [i, [text, w, h]] of labels.entries()) {
    const image = 'label' + (i + 1)
    const file = image + '.png'
    await save(file, png(text, w, h))
    records.push({ image, file, width: String(w), height: String(h), text })
  }
  const items = records.map(({ image, file }) => ({ id: image, file }))
  await save('images.json', JSON.stringify({ version: 1, items }, null, 2) + '\n')
  return records
}
