import { fetchSamples } from '../walkthrough/sources.mjs'

const sites = [
  {
    project: 'mdn/learning-area/21973263ba859ff3477919087b488157f9d618a6',
    directory: 'javascript/apis/document-manipulation',
    files: {
      LICENSE: '36ffd9dc085d529a7e60e1276d73ae5a030b020313e6c5408593a6ae2af39673',
      'shopping-list-finished.html':
        '0a48f23009475e60cf5cf1805612ab01dc4280e17e0d0df8bb5cc609428898e4',
    },
  },
]

await fetchSamples('collections', sites)
