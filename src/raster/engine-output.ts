// Remove the CLI's optional record terminator only. Trimming before the
// control-character check would hide a second line or a tab.
export function ocrLine(raw: string) {
  const text = raw.replace(/\r?\n$/, '')
  if (!text.trim() || text.length > 256 || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text))
    throw new Error('RASTER_OCR_OUTPUT')
  return text
}
