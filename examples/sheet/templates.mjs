import { writeTemplate } from './workbook.mjs'

// The seating template has no cached results. Its rows are distinct from
// both the teaching cases and the CSV used to learn the combined task.
export function seating(file) {
  const headers = ['每室容量', '考生数', '所需考场', '空余座位', '超出首室人数']
  const samples = [
    [20, 18],
    [30, 30],
    [36, 75],
    [25, 174],
  ]
  return writeTemplate(
    file,
    headers,
    samples.map(([capacity, students], i) => {
      const r = i + 2
      return [
        capacity,
        students,
        { formula: `ROUNDUP(B${r}/A${r},0)` },
        { formula: `C${r}*A${r}-B${r}` },
        { formula: `MAX(0,B${r}-A${r})` },
      ]
    }),
  )
}

export function staffing(file, revised = false) {
  const headers = ['考场数', '场内监考', '巡视人数', '旧制总人数', '现行总人数']
  // Both thresholds produce exactly the same cached answers on these rows.
  // Only the unseen three-room case distinguishes the two workbook versions.
  const samples = [
    [1, 2, 1, 3, 3],
    [5, 10, 2, 11, 12],
    [9, 18, 2, 19, 20],
    [12, 24, 2, 25, 26],
  ]
  return writeTemplate(
    file,
    headers,
    samples.map(([rooms, staff, leads, old, total], i) => {
      const r = i + 2
      return [
        rooms,
        { formula: `A${r}*2`, cache: staff },
        { formula: `IF(A${r}>${revised ? 2 : 3},2,1)`, cache: leads },
        { formula: `B${r}+1`, cache: old },
        { formula: `B${r}+C${r}`, cache: total },
      ]
    }),
  )
}
