import { identifier } from '../primitives.js'

function check(ok: boolean): asserts ok {
  if (!ok) throw new Error('WASM_UNSUPPORTED')
}

// Parse the small supported binary profile before asking the engine to compile anything.
// The worker also asks the engine to validate and compile this exact snapshot.
class Reader {
  private pos = 0
  constructor(private readonly bytes: Uint8Array) {}
  byte() {
    check(this.pos < this.bytes.length)
    return this.bytes[this.pos++]!
  }
  require(value: number) {
    check(this.byte() === value)
  }
  done() {
    check(this.pos === this.bytes.length)
  }
  leb(signed = false) {
    let value = 0
    for (let i = 0; i < 5; i++) {
      const b = this.byte()
      if (i === 4) check(signed ? b <= 7 || (b >= 120 && b <= 127) : b <= 15)
      value += (b & 127) * 2 ** (7 * i)
      if (b < 128) return value
    }
    throw new Error('WASM_UNSUPPORTED')
  }
  chunk() {
    const n = this.leb()
    check(n <= this.bytes.length - this.pos)
    this.pos += n
    return this.bytes.subarray(this.pos - n, this.pos)
  }
  section<T>(id: number, decode: (r: Reader, i: number) => T) {
    this.require(id)
    const section = new Reader(this.chunk())
    const count = section.leb()
    check(count >= 1 && count <= 12)
    const items = Array.from({ length: count }, (_, i) => decode(section, i))
    section.done()
    return items
  }
}

const arithmetic = new Set([
  0x1b, // select
  0x45,
  0x46,
  0x47,
  0x48,
  0x4a,
  0x4c,
  0x4e, // eqz, eq, ne and signed comparisons
  0x6a,
  0x6b,
  0x6c,
  0x6d,
  0x6f, // add, sub, mul, div_s, rem_s
])

function validateBody(r: Reader, arity: number | undefined) {
  check(arity !== undefined)
  let depth = 0
  const body = new Reader(r.chunk())
  body.require(0) // No local declarations beyond function parameters.
  for (let i = 0; ; i++) {
    const op = body.byte()
    if (op === 0x0b) break
    check(i < 128)
    if (op === 0x20) {
      check(body.leb() < arity) // local.get
      depth++
    } else if (op === 0x41) {
      body.leb(true) // i32.const
      depth++
    } else {
      check(arithmetic.has(op))
      const consumed = op === 0x1b ? 3 : op === 0x45 ? 1 : 2
      check(depth >= consumed)
      depth += 1 - consumed
    }
  }
  check(depth === 1)
  body.done()
}

export function inspect(bytes: Uint8Array) {
  const module = new Reader(bytes)
  for (const value of [0, 97, 115, 109, 1, 0, 0, 0]) module.require(value)
  const types = module.section(1, (r) => {
    r.require(0x60)
    const arity = r.leb()
    check(arity >= 1 && arity <= 3)
    for (let i = 0; i < arity; i++) r.require(0x7f)
    r.require(1)
    r.require(0x7f)
    return arity
  })
  const functions = module.section(3, (r) => {
    const type = types[r.leb()]
    check(type !== undefined)
    return type
  })
  const exports = module.section(7, (r) => {
    const raw = r.chunk()
    check(raw.length <= 63 && raw.every((v) => v < 128))
    const name = String.fromCharCode(...raw)
    check(identifier.safeParse(name).success)
    r.require(0)
    const arity = functions[r.leb()]
    check(arity !== undefined)
    return { name, arity }
  })
  check(new Set(exports.map((f) => f.name)).size === exports.length)
  check(module.section(10, (r, i) => validateBody(r, functions[i])).length === functions.length)
  module.done()
  return exports
}
