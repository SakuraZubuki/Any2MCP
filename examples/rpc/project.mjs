import { readFile } from 'node:fs/promises'

// The project declares capabilities and example pairs. The field wiring is inferred.
export async function libraryProject(url) {
  const source = await readFile(new URL('./openrpc.json', import.meta.url), 'utf8')
  return {
    version: 1,
    name: 'locateBook',
    sources: ['lookupBook', 'lookupHall'].map((operation) => ({
      kind: 'rpc',
      name: operation,
      operation,
      url,
      document: JSON.parse(source),
    })),
    examples: [
      ['001', '东馆'],
      ['002', '西馆'],
      ['003', '北馆'],
    ].map(([id, hall]) => ({
      input: { id },
      output: { hall },
    })),
  }
}
