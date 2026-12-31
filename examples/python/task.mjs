// The task answers are specified independently of the Python module. No
// task example supplies a monthly rate, month length or intermediate link.
export const task = 'desk_quote'
export const local = 'desk.py'
export const standard = 'stdlib:calendar'
export const plans = 'plans.csv'
export const calculator = 'allocation'
export const calendar = 'month_size'
export const methods = ['truncate', 'next_day', 'prorate']

function quote(plan, year, month, day, cents, days) {
  return { input: { plan, year, month, day }, output: { cents, days } }
}
export const examples = [
  quote('S-17', '2023', '2', '11', '43971', '18'),
  quote('S-39', '2024', '4', '16', '39600', '15'),
  quote('S-45', '2025', '7', '22', '29597', '10'),
  quote('S-50', '2028', '2', '9', '60610', '21'),
  quote('S-68', '2026', '11', '25', '12500', '6'),
]
export const checks = [
  quote('S-24', '2023', '2', '28', '1961', '1'),
  quote('S-24', '2024', '2', '28', '3786', '2'),
  quote('S-93', '2024', '2', '29', '3362', '1'),
  quote('S-93', '2027', '12', '1', '97500', '31'),
]
export function request(snapshot) {
  return {
    version: 1,
    name: task,
    topology: 'graph',
    maxSteps: 3,
    maxCalls: 64,
    sources: [
      { kind: 'catalog', name: calculator },
      { kind: 'dataset', snapshot },
      { kind: 'catalog', name: calendar },
    ],
    examples,
  }
}

// Both approved tariffs are valid integer amounts. The final answers
// distinguish the desk fee from the locker fee, and the two output slots.
export const rules = [
  { from: 'input.plan', to: 2, argument: 'key' },
  { from: 'input.year', to: 3, argument: 'vintage' },
  { from: 'input.month', to: 3, argument: 'period' },
  { from: 'input.day', to: 1, argument: 'activated' },
  { from: 3, field: 'span', to: 1, argument: 'cycle' },
  { from: 2, field: 2, to: 1, argument: 'rate' },
  { from: 2, field: 3, to: 1, argument: 'rate' },
  { from: 1, to: 'output.cents' },
  { from: 1, to: 'output.days' },
]
