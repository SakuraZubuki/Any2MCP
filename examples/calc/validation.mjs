const single = (value, expected) => [{ value }, { value: expected }]
const pair = (left, right, expected) => [{ left, right }, { value: expected }]
export const validation = {
  calc_abs: single('-17.625', '17.625'),
  calc_round_up: single('-1.2', '-1'),
  calc_round_down: single('-1.2', '-2'),
  calc_round: single('3.5', '4'),
  calc_truncate: single('-9.875', '-9'),
  calc_sign: single('0', '0'),
  calc_square: single('-1.125', '1.265625'),
  calc_negate: single('72.5', '-72.5'),
  calc_double: single('10.015', '20.03'),
  calc_half: single('7.001', '3.5005'),
  calc_add: pair('0.1', '0.2', '0.3'),
  calc_subtract: pair('9999.999', '9999.998', '0.001'),
  calc_multiply: pair('-12.5', '0.25', '-3.125'),
  calc_mean: pair('1.001', '2', '1.5005'),
  calc_max: pair('-4', '-8', '-4'),
  calc_min: pair('-3.75', '0.125', '-3.75'),
}
