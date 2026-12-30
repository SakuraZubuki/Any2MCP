export function testGrants(office) {
  // Authorize only the built-in test recipe families. Never derive flags from a manifest.
  const packs = [
    'column',
    'cut',
    'expand',
    'fmt',
    'fold',
    'head',
    'iconv',
    'jq',
    'nl',
    'paste',
    'plutil',
    'rev',
    'sort',
    'tail',
    'textutil',
    'tr',
    'uconv',
    'unexpand',
    'uniq',
    'wc',
  ]
  return [
    ...packs.flatMap((name) => ['--allow-pack', name]),
    '--allow-help',
    'jq',
    '--allow-help',
    'python_json',
    '--allow-pandoc',
    ...(office ? ['--allow-office'] : []),
  ]
}
