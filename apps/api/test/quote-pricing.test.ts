import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateQuoteSubtotal } from '../src/modules/quotes/quote-pricing.service';

const sample = {
  currency: 'USD',
  lines: [
    { code: 'hall', description: 'Hall hire', quantity: 3, unitPriceMinor: 12345 },
    { code: 'chairs', description: 'Chairs', quantity: 2, unitPriceMinor: 220 }
  ]
};

test('calculates exact line amounts and subtotal in minor units', () => {
  const result = calculateQuoteSubtotal(sample);
  assert.equal(result.currency, sample.currency);
  assert.deepEqual(result.lines.map((line) => line.amountMinor), [37035, 440]);
  assert.equal(result.subtotalMinor, 37475);
});

test('does not expose tax, payable total, hold, or confirmation decisions', () => {
  const result = calculateQuoteSubtotal(sample);
  assert.deepEqual(Object.keys(result).sort(), [
    'currency', 'lines', 'subtotalMinor'
  ]);
  assert.equal(calculateQuoteSubtotal(sample).subtotalMinor, result.subtotalMinor);
});

test('rejects duplicate codes and invalid currency', () => {
  assert.throws(() => calculateQuoteSubtotal({
    ...sample,
    lines: [sample.lines[0], sample.lines[0]]
  }));
  assert.throws(() => calculateQuoteSubtotal({ ...sample, currency: 'usd' }));
});

test('rejects missing or invalid line amounts', () => {
  assert.throws(() => calculateQuoteSubtotal({ ...sample, lines: [] }));
  assert.throws(() => calculateQuoteSubtotal({
    ...sample,
    lines: [{ ...sample.lines[0], quantity: 0 }]
  }));
  assert.throws(() => calculateQuoteSubtotal({
    ...sample,
    lines: [{ ...sample.lines[0], unitPriceMinor: 0.5 }]
  }));
});

test('rejects line and accumulated subtotal overflow', () => {
  assert.throws(() => calculateQuoteSubtotal({
    ...sample,
    lines: [{ ...sample.lines[0], quantity: 2, unitPriceMinor: Number.MAX_SAFE_INTEGER }]
  }), RangeError);
  assert.throws(() => calculateQuoteSubtotal({
    ...sample,
    lines: [
      { code: 'a', description: 'First', quantity: 1, unitPriceMinor: Number.MAX_SAFE_INTEGER },
      { code: 'b', description: 'Second', quantity: 1, unitPriceMinor: 1 }
    ]
  }), RangeError);
});
