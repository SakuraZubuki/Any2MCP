import { fetchSamples } from '../walkthrough/sources.mjs'

const sites = [
  {
    project: 'khdxsohee/scribble/02e283e91085338039735f2c9da73dc1dc17450b',
    files: {
      LICENSE: 'b0f3d99ac5db555b88f87a41dd36213b3e7cef96ce8a850996bbd547416f687d',
      'index.html': '7422c6213ef0c24ed4608bd71bb85a49e2160b191df469ff1e65d2d8d3fac14b',
      'style.css': 'ca25edbca214d904da1e43805830b87a581ecdffe9e899375284af52eb57d533',
      'script.js': 'e9f3e7f81b5bfc7653bb75b59ad5ddff6e1718355468fa4d8d894dcf4aa020de',
    },
  },
]

await fetchSamples('documents', sites, { limit: 8192, retry: true })
