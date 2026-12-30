// Independent reference multipliers from SI definitions and NIST tables.
// Only these exact built-in unit pairs may ever reach the system program.
const definitions = [
  ['inch_to_cm', 'length', 'inch', 'cm', 2.54],
  ['cm_to_meter', 'length', 'cm', 'meter', 0.01],
  ['foot_to_meter', 'length', 'foot', 'meter', 0.3048],
  ['yard_to_meter', 'length', 'yard', 'meter', 0.9144],
  ['mile_to_km', 'length', 'mile', 'km', 1.609344],
  ['nautical_mile_to_meter', 'length', 'nmile', 'meter', 1852],
  ['acre_to_square_meter', 'area', 'acre', 'm2', 4046.8564224],
  ['hectare_to_square_meter', 'area', 'hectare', 'm2', 10000],
  ['liter_to_ml', 'volume', 'liter', 'milliliter', 1000],
  ['us_gallon_to_liter', 'volume', 'gallon', 'liter', 3.785411784],
  ['pound_to_kg', 'mass', 'pound', 'kg', 0.45359237],
  ['ounce_to_gram', 'mass', 'ounce', 'gram', 28.349523125],
  ['kg_to_gram', 'mass', 'kg', 'gram', 1000],
  ['gram_to_kg', 'mass', 'gram', 'kg', 0.001],
  ['minute_to_second', 'duration', 'minute', 'sec', 60],
  ['hour_to_minute', 'duration', 'hour', 'minute', 60],
  ['hour_to_second', 'duration', 'hour', 'sec', 3600],
  ['mph_to_kmh', 'speed', 'mph', 'km/hr', 1.609344],
  ['knot_to_kmh', 'speed', 'knot', 'km/hr', 1.852],
  ['mps_to_kmh', 'speed', 'm/sec', 'km/hr', 3.6],
  ['bar_to_pascal', 'pressure', 'bar', 'pascal', 100000],
  ['atm_to_pascal', 'pressure', 'atm', 'pascal', 101325],
  ['khz_to_hz', 'frequency', 'kilohertz', 'hertz', 1000],
  ['joule_to_kilojoule', 'energy', 'joule', 'kilojoule', 0.001],
  ['kwh_to_joule', 'energy', 'kilowatt-hour', 'joule', 3600000],
  ['kw_to_watt', 'power', 'kilowatt', 'watt', 1000],
  ['kilonewton_to_newton', 'force', 'kilonewton', 'newton', 1000],
  ['byte_to_bit', 'information', 'byte', 'bit', 8],
  ['kibibyte_to_byte', 'information', 'kibibyte', 'byte', 1024],
  ['mebibyte_to_kibibyte', 'information', 'mebibyte', 'kibibyte', 1024],
  ['turn_to_degree', 'angle', 'turn', 'degree', 360],
  ['degree_to_arcminute', 'angle', 'degree', 'arcmin', 60],
] as const

export type Recipe = Readonly<{
  operation: string
  dimension: string
  from: string
  to: string
  factor: number
}>
export const recipes: readonly Recipe[] = Object.freeze(
  definitions.map(([operation, dimension, from, to, factor]) =>
    Object.freeze({ operation, dimension, from, to, factor }),
  ),
)
