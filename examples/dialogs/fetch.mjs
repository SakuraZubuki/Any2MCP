import { fetchSamples } from '../walkthrough/sources.mjs'

const sites = [
  {
    project: 'mdn/dom-examples/482bdd4e805ba5f683d3817af531b8250d179e3f',
    directory: 'htmldialogelement-basic',
    files: {
      LICENSE: '36ffd9dc085d529a7e60e1276d73ae5a030b020313e6c5408593a6ae2af39673',
      'index.html': 'e40d83af46a0e575b08f49fd95de3efe4f931bfbf3e575a799a67a3405646fe8',
    },
  },
]

await fetchSamples('dialogs', sites)
