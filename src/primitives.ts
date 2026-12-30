import { z } from 'zod'
export const identifier = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/)
  .refine((name) => !(name in Object.prototype) && name !== 'prototype', 'Reserved name')
export const label = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\x00-\x1f\x7f]+$/)
export const localOrigin = z.string().refine((s) => {
  try {
    const url = new URL(s)
    return (
      url.origin === s &&
      url.protocol === 'http:' &&
      url.hostname === '127.0.0.1' &&
      Number(url.port) >= 1024
    )
  } catch {
    return false
  }
}, 'Expected http://127.0.0.1:PORT with an explicit unprivileged port')

export const pathName = z
  .string()
  .max(256)
  .regex(/^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]*$/)
export const field = z
  .strictObject({
    name: identifier,
    min: z.number().int().min(0).max(4096),
    max: z.number().int().positive().max(4096),
  })
  .refine((f) => f.min <= f.max, 'Impossible length constraints')
