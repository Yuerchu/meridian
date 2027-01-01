/**
 * A canonical, base-10 signed 64-bit integer carried over JSON as a string.
 *
 * JavaScript `JSON.parse` decodes JSON numbers as IEEE-754 doubles, which lose
 * precision outside `±(2^53 - 1)` (for example, `9007199254740993` silently
 * rounds to `9007199254740992`). Keeping 64-bit integers as canonical decimal
 * strings preserves every bit across IPC while Rust keeps native `i64`.
 */
declare const i64StringBrand: unique symbol
export type I64String = string & { readonly [i64StringBrand]: true }

const CANONICAL_I64_PATTERN = /^(?:0|-?[1-9][0-9]*)$/
const I64_MIN = -(1n << 63n)
const I64_MAX = (1n << 63n) - 1n

/**
 * Assert that an untrusted wire or user value is a canonical base-10 signed
 * 64-bit integer string within `[-9223372036854775808, 9223372036854775807]`.
 */
export function assertI64String(value: unknown): I64String {
  if (typeof value !== 'string' || !CANONICAL_I64_PATTERN.test(value)) {
    throw new TypeError(`I64 wire value must be a canonical base-10 integer string: ${JSON.stringify(value)}`)
  }
  const parsed = BigInt(value)
  if (parsed < I64_MIN || parsed > I64_MAX) {
    throw new RangeError(`I64 wire value is out of signed 64-bit integer range: ${value}`)
  }
  return value as I64String
}
