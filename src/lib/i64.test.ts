import { assertI64String } from './i64'

describe('assertI64String', () => {
  it('accepts full signed 64-bit integer range losslessly as canonical base-10 strings', () => {
    const valid = ['-9223372036854775808', '9223372036854775807', '9007199254740993', '0', '42', '-42']
    for (const sample of valid) {
      expect(assertI64String(sample)).toBe(sample)
    }
  })

  it('rejects raw numbers, non-canonical strings, and out-of-range integers', () => {
    const invalid: unknown[] = [
      0,
      42,
      9_007_199_254_740_992,
      null,
      undefined,
      '',
      '-',
      '-0',
      '+1',
      '00',
      '01',
      '-01',
      ' 42',
      '42 ',
      '42.0',
      '1e5',
      '9223372036854775808',
      '-9223372036854775809',
    ]
    for (const sample of invalid) {
      expect(() => assertI64String(sample)).toThrow()
    }
  })
})
