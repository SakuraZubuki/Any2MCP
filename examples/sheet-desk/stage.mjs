import { writeTemplate } from '../sheet/workbook.mjs'

export async function writeStage(file, changed = false) {
  const headers = [
    '单灯日租',
    '灯具数量',
    '租用天数',
    '配送里程',
    '当日租金',
    '档期租金',
    '装箱数',
    '配送费',
  ]
  const rows = [
    [55, 8, 2, 17],
    [75, 16, 4, 42],
    [90, 22, 5, 30],
  ].map((data, i) => {
    const r = i + 2
    return [
      ...data,
      { formula: 'A' + r + '*B' + r },
      { formula: 'E' + r + '*C' + r },
      { formula: 'ROUNDUP(B' + r + '/' + (changed ? 8 : 6) + ',0)' },
      { formula: 'D' + r + '*2+80' },
    ]
  })
  await writeTemplate(file, headers, rows)
}

// Independently specified orders. Never calculate their expected answers
// from the spreadsheet under test or derive the column assignment here.
export const orders = [
  ['3', '8', '45', '360', '1080'],
  ['5', '14', '60', '840', '4200'],
  ['2', '25', '38', '950', '1900'],
  ['4', '18', '72', '1296', '5184'],
].map(([days, fixtures, rate, daily, total]) => ({
  input: { days, fixtures, rate },
  output: { daily, total },
}))
export const cases = ['2', '3', '5', '3']
