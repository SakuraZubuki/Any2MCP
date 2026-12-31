import { fetchSamples } from '../walkthrough/sources.mjs'

const sites = [
  {
    project:
      'shaheldev-arch/Markdown-Note-Taking-Live-Previewer/155813b8691977e5451120f6858cba56dbda6a28',
    files: {
      LICENSE: '292c55ecf46d6419836dc092758a98c576af1abf9a2010ca96cb5f92d9d5732b',
      'index.html': '3a5b8140223995d8582da39efdb46ade1a707cbbbe71945c689000c3fedf58f3',
    },
  },
]

await fetchSamples('persistence', sites)
