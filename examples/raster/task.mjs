// End-to-end answers are independent of the generator and the CSV. The
// printed marks never appear in discovery samples or policy rules.
export const name = 'archive_scan'
export const measure = 'measure'
export const recognize = 'read_mark'
export const dimensions = ['magick', 'exiftool', 'sips']
export const ocr = ['tesseract']
export const readers = [...dimensions, ...ocr]
function example(scan, series, width) {
  return { input: { scan }, output: { series, width } }
}
export const examples = [
  example('label1', '航海地图', '284'),
  example('label2', '铁路时刻表', '300'),
  example('label3', '植物图谱', '268'),
  example('label4', '手绘明信片', '292'),
  example('label5', '建筑图纸', '320'),
]
export const fresh = [
  example('label6', '戏剧海报', '278'),
  example('label7', '展览图录', '312'),
  example('label8', '电影剧照', '298'),
]

export function request(snapshot) {
  return {
    version: 1,
    name,
    topology: 'graph',
    maxSteps: 3,
    maxCalls: 64,
    sources: [
      { kind: 'dataset', snapshot },
      { kind: 'catalog', name: measure },
      { kind: 'catalog', name: recognize },
    ],
    examples,
  }
}

// Operators can only receive a scan ID. Several lookup keys, fields and
// terminal projections are permitted. The examples determine their wiring.
export const rules = [
  { from: 'input.scan', to: 2, argument: 'image' },
  { from: 'input.scan', to: 3, argument: 'image' },
  { from: 3, field: 'serial', to: 1, argument: 'key' },
  { from: 2, to: 1, argument: 'key' },
  { from: 1, to: 'output.series' },
  { from: 2, to: 'output.width' },
]
