export function identityHeading(s: string) {
  const key = s
    .normalize('NFKC')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[._#\s-]+/g, ' ')
    .trim()
  return (
    /(?:^| )(?:id|uid|uuid|sku|isbn|issn|ean|upc|key|code|ref|no|number)$/.test(key) ||
    /(?:编号|货号|编码|书号|单号|序列号|代码|型号)$/.test(key)
  )
}

export function privateFields(caption: string | null, headings: string[]) {
  const sensitive =
    /password|passwd|passphrase|secret|authenticat|credential|api.?key|private.?key|(?:access|refresh|session).?token|^token$|密码|密钥|口令|令牌|凭据|验证码/i
  return [caption ?? '', ...headings].some((h) => sensitive.test(h.normalize('NFKC')))
}

// Re-run the same key choice on every lookup. An incidental change in
// uniqueness must never silently switch the public lookup to another column.
export function cardKeys(headings: string[], unique: string[]) {
  const recognized = headings.filter(identityHeading)
  return (recognized.length ? recognized : headings).filter((name) => unique.includes(name))
}
