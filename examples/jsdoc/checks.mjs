// Both oracles are handwritten. The first is provided to learn-jsdoc.
// The second is only sent to the exported single-operation MCP server.
function operation(method, check, trial, alias) {
  const name = 'js_' + (alias ?? method.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase()))
  const sample = (values) => ({ args: values.slice(0, -1), expected: values.at(-1) })
  return { name, method, check: sample(check), trial: sample(trial) }
}

export const libraries = [
  {
    id: 'lodash',
    version: '4.18.1',
    sha256: 'f5465f55566bf544aad0a31c6135889ca1ed81eea8f53ec61c6cbe86926f07cf',
    operations: [
      operation('gt', [7, 4, true], [9, 9, false]),
      operation('gte', [-3, -3, true], [3, 6, false]),
      operation('lt', [8, 4, false], [-2, 0, true]),
      operation('lte', [6, 6, true], [-1, -4, false]),
      operation('clamp', [22, 0, 15, 15], [-3, 1, 8, 1]),
      operation('inRange', [9, 10, true], [5, 5, false]),
      operation('inRange', [6, 2, 6, false], [8, 10, 7, true], 'in_range_between'),
      operation('camelCase', ['paper-tray', 'paperTray'], ['Order Line', 'orderLine']),
      operation('kebabCase', ['ParcelBox', 'parcel-box'], ['Quality Review', 'quality-review']),
      operation('snakeCase', ['PrintSheet', 'print_sheet'], ['Release Notes', 'release_notes']),
      operation('startCase', ['reading_list', 'Reading List'], ['winter-sale', 'Winter Sale']),
      operation('lowerCase', ['TaskBoard', 'task board'], ['DRAFT_COPY', 'draft copy']),
      operation('upperCase', ['CoverPage', 'COVER PAGE'], ['paper-size', 'PAPER SIZE']),
      operation('lowerFirst', ['ReportCard', 'reportCard'], ['InvoiceRow', 'invoiceRow']),
      operation('upperFirst', ['roomKey', 'RoomKey'], ['jobQueue', 'JobQueue']),
      operation('toLower', ['PAPER-ID', 'paper-id'], ['Part_No', 'part_no']),
      operation('toUpper', ['job-id', 'JOB-ID'], ['Room_No', 'ROOM_NO']),
      operation('startsWith', ['invoice', 'inv', true], ['invoice', 'voi', false]),
      operation('endsWith', ['plan.csv', '.csv', true], ['plan.txt', '.csv', false]),
      operation('pad', ['Q1', 6, '  Q1  '], ['Tax', 6, ' Tax  ']),
      operation('padStart', ['7', 3, '  7'], ['P2', 5, '   P2']),
      operation('padEnd', ['box', 5, 'box  '], ['Kg', 4, 'Kg  ']),
      operation('repeat', ['ab', 3, 'ababab'], ['OK', 2, 'OKOK']),
      operation('ceil', [12.301, 1, 12.4], [375, -1, 380]),
      operation('floor', [7.243, 1, 7.2], [379, -1, 370]),
      operation('round', [14.76, 1, 14.8], [341, -1, 340]),
    ],
  },
  {
    id: 'inflection',
    version: '3.0.2',
    sha256: '5c3ad07e7a516ee7a18fd830ff648278f888e746d02c1390ad5c8aa15af45da5',
    operations: [
      operation('pluralize', ['child', 'children'], ['category', 'categories']),
      operation('singularize', ['children', 'child'], ['categories', 'category']),
      operation('inflect', ['chairs', 1, 'chair'], ['book', 3, 'books']),
      operation('underscore', ['RoomCharge', 'room_charge'], ['BookTitle', 'book_title']),
      operation('dasherize', ['print_job', 'print-job'], ['New Entry', 'New-Entry']),
      operation('titleize', ['paper_tray', 'Paper Tray'], ['annual_report', 'Annual Report']),
    ],
  },
]
