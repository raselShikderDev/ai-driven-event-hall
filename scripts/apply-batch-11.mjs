#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

// Batch 11: pure, backend-side quote subtotal calculation. No quote issuance,
// booking writes, tax calculation, or payment decisions are made here.
const args = process.argv.slice(2);
if (args.some((arg) => arg !== '--dry-run' && arg !== '--force')) {
  console.error('Usage: node scripts/apply-batch-11.mjs [--dry-run] [--force]');
  process.exit(2);
}
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const root = fs.realpathSync(process.cwd());

const files = new Map([
  ['packages/shared-types/src/quotes.ts', [
    "import { z } from 'zod';",
    '',
    '// Prices are integer minor currency units. This contract is a subtotal',
    '// calculation only; it is NOT an issued quote or a payable amount.',
    'const SafeMinorUnitsSchema = z.number().int().nonnegative().refine(',
    '  Number.isSafeInteger,',
    "  'Amount must be a safe integer in minor currency units.'",
    ');',
    '',
    'export const QuoteLineInputSchema = z.object({',
    '  code: z.string().min(1),',
    '  description: z.string().min(1),',
    '  quantity: z.number().int().positive().refine(Number.isSafeInteger),',
    '  unitPriceMinor: SafeMinorUnitsSchema',
    '}).strict();',
    '',
    'export const QuoteSubtotalInputSchema = z.object({',
    '  currency: z.string().regex(/^[A-Z]{3}$/),',
    '  lines: z.array(QuoteLineInputSchema).min(1)',
    '}).strict().superRefine((value, ctx) => {',
    '  const seen = new Set<string>();',
    '  value.lines.forEach((line, index) => {',
    '    if (seen.has(line.code)) {',
    '      ctx.addIssue({',
    '        code: z.ZodIssueCode.custom,',
    "        message: 'Duplicate line code.',",
    "        path: ['lines', index, 'code']",
    '      });',
    '    }',
    '    seen.add(line.code);',
    '  });',
    '});',
    '',
    'export const QuoteSubtotalResultSchema = z.object({',
    '  currency: z.string().regex(/^[A-Z]{3}$/),',
    '  lines: z.array(QuoteLineInputSchema.extend({ amountMinor: SafeMinorUnitsSchema })),',
    '  subtotalMinor: SafeMinorUnitsSchema',
    '}).strict();',
    '',
    'export type QuoteSubtotalInput = z.infer<typeof QuoteSubtotalInputSchema>;',
    'export type QuoteSubtotalResult = z.infer<typeof QuoteSubtotalResultSchema>;',
  ].join('\n') + '\n'],
  ['apps/api/src/modules/quotes/quote-pricing.service.ts', [
    'import {',
    '  QuoteSubtotalInputSchema,',
    '  QuoteSubtotalResultSchema,',
    '  type QuoteSubtotalResult',
    "} from '@eventhall/shared-types';",
    '',
    'const MAX_SAFE_MINOR_UNITS = BigInt(Number.MAX_SAFE_INTEGER);',
    '',
    '/**',
    ' * Computes an itemized subtotal without trusting a client-supplied total.',
    ' * Staff-supplied unit prices still require authorization and versioned',
    ' * persistence before they can become a customer-facing quote.',
    ' * Tax, discounts, deposits, and payable totals are intentionally excluded.',
    ' */',
    'export function calculateQuoteSubtotal(input: unknown): QuoteSubtotalResult {',
    '  const parsed = QuoteSubtotalInputSchema.parse(input);',
    '  let subtotal = 0n;',
    '  const lines = parsed.lines.map((line) => {',
    '    const amount = BigInt(line.quantity) * BigInt(line.unitPriceMinor);',
    '    if (amount > MAX_SAFE_MINOR_UNITS) {',
    "      throw new RangeError('Line amount exceeds the safe minor-unit limit.');",
    '    }',
    '    subtotal += amount;',
    '    if (subtotal > MAX_SAFE_MINOR_UNITS) {',
    "      throw new RangeError('Subtotal exceeds the safe minor-unit limit.');",
    '    }',
    '    return { ...line, amountMinor: Number(amount) };',
    '  });',
    '  return QuoteSubtotalResultSchema.parse({',
    '    currency: parsed.currency,',
    '    lines,',
    '    subtotalMinor: Number(subtotal)',
    '  });',
    '}',
  ].join('\n') + '\n'],
  ['apps/api/test/quote-pricing.test.ts', [
    "import assert from 'node:assert/strict';",
    "import test from 'node:test';",
    "import { calculateQuoteSubtotal } from '../src/modules/quotes/quote-pricing.service';",
    '',
    'const sample = {',
    "  currency: 'USD',",
    '  lines: [',
    "    { code: 'hall', description: 'Hall hire', quantity: 3, unitPriceMinor: 12345 },",
    "    { code: 'chairs', description: 'Chairs', quantity: 2, unitPriceMinor: 220 }",
    '  ]',
    '};',
    '',
    "test('calculates exact line amounts and subtotal in minor units', () => {",
    '  const result = calculateQuoteSubtotal(sample);',
    '  assert.equal(result.currency, sample.currency);',
    '  assert.deepEqual(result.lines.map((line) => line.amountMinor), [37035, 440]);',
    '  assert.equal(result.subtotalMinor, 37475);',
    '});',
    '',
    "test('does not expose tax, payable total, hold, or confirmation decisions', () => {",
    '  const result = calculateQuoteSubtotal(sample);',
    '  assert.deepEqual(Object.keys(result).sort(), [',
    "    'currency', 'lines', 'subtotalMinor'",
    '  ]);',
    '  assert.equal(calculateQuoteSubtotal(sample).subtotalMinor, result.subtotalMinor);',
    '});',
    '',
    "test('rejects duplicate codes and invalid currency', () => {",
    '  assert.throws(() => calculateQuoteSubtotal({',
    '    ...sample,',
    '    lines: [sample.lines[0], sample.lines[0]]',
    '  }));',
    "  assert.throws(() => calculateQuoteSubtotal({ ...sample, currency: 'usd' }));",
    '});',
    '',
    "test('rejects missing or invalid line amounts', () => {",
    '  assert.throws(() => calculateQuoteSubtotal({ ...sample, lines: [] }));',
    '  assert.throws(() => calculateQuoteSubtotal({',
    '    ...sample,',
    '    lines: [{ ...sample.lines[0], quantity: 0 }]',
    '  }));',
    '  assert.throws(() => calculateQuoteSubtotal({',
    '    ...sample,',
    '    lines: [{ ...sample.lines[0], unitPriceMinor: 0.5 }]',
    '  }));',
    '});',
    '',
    "test('rejects line and accumulated subtotal overflow', () => {",
    '  assert.throws(() => calculateQuoteSubtotal({',
    '    ...sample,',
    '    lines: [{ ...sample.lines[0], quantity: 2, unitPriceMinor: Number.MAX_SAFE_INTEGER }]',
    '  }), RangeError);',
    '  assert.throws(() => calculateQuoteSubtotal({',
    '    ...sample,',
    '    lines: [',
    "      { code: 'a', description: 'First', quantity: 1, unitPriceMinor: Number.MAX_SAFE_INTEGER },",
    "      { code: 'b', description: 'Second', quantity: 1, unitPriceMinor: 1 }",
    '    ]',
    '  }), RangeError);',
    '});',
  ].join('\n') + '\n'],
]);

const patches = new Map([
  ['packages/shared-types/src/index.ts', (text) => {
    if (/from\s*['"]\.\/quotes['"]/.test(text)) {
      throw new Error('Quote exports already exist; inspect shared-types before applying.');
    }
    const nl = text.includes('\r\n') ? '\r\n' : '\n';
    return text + (text.endsWith('\n') ? '' : nl) + "export * from './quotes';" + nl;
  }],
  ['apps/api/package.json', (text) => {
    const pkg = JSON.parse(text);
    if (typeof pkg.scripts?.test !== 'string') {
      throw new Error('apps/api/package.json has no test script.');
    }
    if (pkg.scripts.test.includes('test/quote-pricing.test.ts')) {
      throw new Error('Quote pricing test is already registered; inspect before applying.');
    }
    const expression = /("test"\s*:\s*)("(?:\\.|[^"\\])*")/g;
    let match;
    let matches = 0;
    let changed = text;
    while ((match = expression.exec(text)) !== null) {
      if (JSON.parse(match[2]) !== pkg.scripts.test) continue;
      matches += 1;
      changed = text.slice(0, match.index) + match[1] +
        JSON.stringify(pkg.scripts.test + ' test/quote-pricing.test.ts') +
        text.slice(match.index + match[0].length);
    }
    if (matches !== 1) throw new Error('Could not uniquely locate API test script in package.json.');
    JSON.parse(changed);
    return changed;
  }],
]);

function safeTarget(relativePath) {
  if (path.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath) ||
      relativePath.split(/[\\/]+/).some((part) => !part || part === '.' || part === '..')) {
    throw new Error('Unsafe path: ' + relativePath);
  }
  const target = path.resolve(root, relativePath);
  const rel = path.relative(root, target);
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw new Error('Path escapes project root: ' + relativePath);
  }
  let parent = path.dirname(target);
  while (parent !== root) {
    if (fs.existsSync(parent)) {
      const stat = fs.lstatSync(parent);
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        throw new Error('Unsafe parent directory: ' + parent);
      }
    }
    const next = path.dirname(parent);
    if (next === parent) throw new Error('Could not resolve parent: ' + parent);
    parent = next;
  }
  return target;
}

function backupPath(target) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let candidate = target + '.bak-' + stamp;
  let suffix = 1;
  while (fs.existsSync(candidate)) candidate = target + '.bak-' + stamp + '-' + suffix++;
  return candidate;
}

function main() {
  if (!fs.existsSync(path.join(root, 'apps/api/src/modules/inquiries/inquiries.routes.ts')) ||
      !fs.existsSync(path.join(root, 'packages/shared-types/src/index.ts'))) {
    throw new Error('Run from the EventHall project root after the API module move.');
  }
  const targets = [...files.keys(), ...patches.keys()];
  if (targets.length !== 5 || new Set(targets).size !== targets.length) {
    throw new Error('Manifest is incomplete or contains duplicate paths.');
  }
  const located = targets.map((name) => [name, safeTarget(name)]);
  console.log('EventHall Batch 11 targets:');
  for (const [name, target] of located) {
    console.log('  ' + name + ' — ' + (files.has(name) ? 'create' : 'modify'));
    if (fs.existsSync(target)) {
      const stat = fs.lstatSync(target);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new Error('Target is not a regular file: ' + name);
      }
    } else if (patches.has(name)) {
      throw new Error('Required file missing: ' + name);
    }
  }
  const conflicts = located.filter(([name, target]) => files.has(name) && fs.existsSync(target));
  if (conflicts.length) {
    throw new Error('Refusing to overwrite new batch files: ' + conflicts.map(([name]) => name).join(', '));
  }
  if (!force) {
    throw new Error('This batch modifies two existing files. Re-run with --force to back them up first. Nothing written.');
  }
  const updated = [...patches].map(([name, patch]) => [name, patch(fs.readFileSync(safeTarget(name), 'utf8'))]);
  if (dryRun) {
    console.log('[DRY RUN] No files written. Existing files will be backed up on apply.');
    return;
  }
  for (const name of patches.keys()) {
    const target = safeTarget(name);
    const backup = backupPath(target);
    fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
    console.log('Backup: ' + path.relative(root, backup));
  }
  for (const [name, content] of files) {
    const target = safeTarget(name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, { encoding: 'utf8', flag: 'wx' });
    console.log('Created: ' + name);
  }
  for (const [name, content] of updated) {
    fs.writeFileSync(safeTarget(name), content, { encoding: 'utf8' });
    console.log('Updated: ' + name);
  }
  console.log('Batch 11 written. Run the API tests before proceeding.');
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}