#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
if (args.some((arg) => arg !== '--dry-run' && arg !== '--force')) {
  console.error('Allowed options: --dry-run, --force');
  process.exit(2);
}
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const root = fs.realpathSync(process.cwd());
if (!fs.existsSync(path.join(root, 'apps', 'api', 'src', 'app.ts')) ||
    !fs.existsSync(path.join(root, 'packages', 'database', 'prisma', 'schema.prisma'))) {
  console.error('Run from the EventHall project root.');
  process.exit(1);
}

const servicePath = 'apps/api/src/modules/payments/stripe-webhook.service.ts';
const checkoutPath = 'apps/api/src/modules/payments/payments.service.ts';
const checkoutRoutesPath = 'apps/api/src/modules/payments/payments.routes.ts';
const webhookRoutesPath = 'apps/api/src/modules/payments/webhook.routes.ts';
const schemaPath = 'packages/database/prisma/schema.prisma';
const packagePath = 'apps/api/package.json';
const migrationPath = 'packages/database/prisma/migrations/4_scope_stripe_event_uniqueness/migration.sql';
const testPath = 'apps/api/test/stripe-safety.test.ts';
const paths = [servicePath, checkoutPath, checkoutRoutesPath, webhookRoutesPath, schemaPath, packagePath, migrationPath, testPath];

function safePath(relative) {
  if (!relative || path.isAbsolute(relative) || path.win32.isAbsolute(relative)) {
    throw new Error('Absolute or empty path: ' + relative);
  }
  const parts = relative.split(/[\\/]+/);
  if (parts.some((p) => !p || p === '.' || p === '..')) throw new Error('Unsafe path: ' + relative);
  const target = path.resolve(root, ...parts);
  const rel = path.relative(root, target);
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw new Error('Path escapes root: ' + relative);
  let ancestor = path.dirname(target);
  while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
  const realAncestor = fs.realpathSync(ancestor);
  const realRel = path.relative(root, realAncestor);
  if (realRel === '..' || realRel.startsWith('..' + path.sep) || path.isAbsolute(realRel)) {
    throw new Error('Symlinked parent escapes root: ' + relative);
  }
  return target;
}
function regularExisting(file, relative) {
  if (!fs.existsSync(file)) throw new Error('Expected existing file missing: ' + relative);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Not a regular file: ' + relative);
  return fs.readFileSync(file, 'utf8');
}
function replaceOne(text, search, replacement, label) {
  const first = text.indexOf(search);
  if (first < 0 || text.indexOf(search, first + search.length) >= 0) {
    throw new Error('Expected exactly one match in ' + label + '; no files were changed.');
  }
  return text.slice(0, first) + replacement + text.slice(first + search.length);
}
function eol(text) { return text.includes('\r\n') ? '\r\n' : '\n'; }

const migration = [
  '-- The old global unique index prevented unrelated outbox events for the same reservation.',
  '-- Keep event-id uniqueness only for Stripe webhook receipts.',
  'DROP INDEX IF EXISTS "outbox_events_aggregate_type_aggregate_id_key";',
  'CREATE UNIQUE INDEX "outbox_events_stripe_webhook_event_id_key"',
  'ON "outbox_events" ("aggregate_id")',
  'WHERE "aggregate_type" = \'STRIPE_WEBHOOK\';',
  ''
].join('\n');

const testFile = [
  "import assert from 'node:assert/strict';",
  "import test from 'node:test';",
  "import express from 'express';",
  "import request from 'supertest';",
  "import { initiateDepositCheckout, type PaymentsRepository } from '../src/modules/payments/payments.service';",
  "import { computeStripeHmac } from '../src/modules/payments/stripe-webhook.service';",
  "import { createPaymentWebhookRouter } from '../src/modules/payments/webhook.routes';",
  '',
  "test('production checkout cannot initiate Stripe payments while confirmation is unsafe', async () => {",
  '  let created = false;',
  '  const repository: PaymentsRepository = {',
  '    async findByIdempotencyKey() { return null; },',
  '    async findByIdWithCustomer() { return null; },',
  '    async findQuoteCheckoutContext(quoteId) {',
  '      return {',
  "        quoteId, reservationId: '22222222-2222-4222-8222-222222222222',",
  "        customerId: '33333333-3333-4333-8333-333333333333',",
  "        quoteStatus: 'ACCEPTED', quoteExpiresAt: new Date(Date.now() + 60000),",
  "        depositRequiredMinor: 10000, currency: 'USD',",
  "        reservationStatus: 'AWAITING_PAYMENT', holdExpiresAt: new Date(Date.now() + 60000),",
  '        settledDepositMinor: 0',
  '      };',
  '    },',
  '    async createPendingCheckoutPayment() { created = true; throw new Error("Should not reach database"); }',
  '  };',
  '  await assert.rejects(',
  '    initiateDepositCheckout(repository, {',
  "      userId: '33333333-3333-4333-8333-333333333333',",
  "      rawBody: { quoteId: '11111111-1111-4111-8111-111111111111' },",
  "      idempotencyKey: 'batch20safety_123456', env: { PAYMENT_PROVIDER: 'stripe' }",
  '    }),',
  '    /STRIPE_CHECKOUT_PAUSED/',
  '  );',
  '  assert.equal(created, false);',
  '});',
  '',
  "test('default webhook returns 503 before claiming an event or confirming a booking', async () => {",
  '  const previous = process.env.STRIPE_WEBHOOK_SECRET;',
  "  const secret = 'whsec_batch20_test_not_a_real_key';",
  '  process.env.STRIPE_WEBHOOK_SECRET = secret;',
  '  try {',
  '    const app = express();',
  "    app.use('/api/v1/webhooks/payment-provider', express.raw({ type: 'application/json' }));",
  "    app.use('/api/v1/webhooks/payment-provider', createPaymentWebhookRouter());",
  '    const payload = JSON.stringify({',
  "      id: 'evt_batch20_safety', type: 'checkout.session.completed',",
  '      data: { object: { id: "cs_test_batch20", payment_status: "paid", amount_total: 10000, currency: "usd" } }',
  '    });',
  '    const timestamp = Math.floor(Date.now() / 1000);',
  "    const signature = 't=' + timestamp + ',v1=' + computeStripeHmac(payload, timestamp, secret);",
  '    const response = await request(app)',
  "      .post('/api/v1/webhooks/payment-provider')",
  "      .set('Content-Type', 'application/json')",
  "      .set('stripe-signature', signature)",
  '      .send(payload);',
  '    assert.equal(response.status, 503);',
  "    assert.equal(response.body.error.code, 'STRIPE_CONFIRMATION_PAUSED');",
  '  } finally {',
  '    if (previous === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;',
  '    else process.env.STRIPE_WEBHOOK_SECRET = previous;',
  '  }',
  '});',
  ''
].join('\n');

function plan() {
  const files = new Map(paths.map((p) => [p, safePath(p)]));
  const updates = new Map();
  const service = regularExisting(files.get(servicePath), servicePath);
  const marker = '  const eventId = event.id;' + eol(service) + '  const eventType = event.type;';
  updates.set(servicePath, replaceOne(service, marker,
    marker + eol(service) + eol(service) +
    "  // Batch 20 safety interlock: production processing must not claim or confirm" + eol(service) +
    "  // Stripe events until paid-proof and confirmation gates are transactional." + eol(service) +
    "  if (repo === prismaWebhookRepository && eventType === 'checkout.session.completed') {" + eol(service) +
    "    throw new Error('STRIPE_CONFIRMATION_PAUSED');" + eol(service) +
    '  }', servicePath));

  const checkout = regularExisting(files.get(checkoutPath), checkoutPath);
  const checkoutMarker = '  const adapter = params.provider || resolvePaymentProvider(params.env);';
  updates.set(checkoutPath, replaceOne(checkout, checkoutMarker,
    "  // Do not collect new Stripe payments while the live confirmation path is unsafe." + eol(checkout) +
    "  if (!params.provider && (params.env ?? process.env).PAYMENT_PROVIDER?.trim().toLowerCase() === 'stripe') {" + eol(checkout) +
    "    throw new Error('STRIPE_CHECKOUT_PAUSED');" + eol(checkout) +
    '  }' + eol(checkout) + checkoutMarker, checkoutPath));

  const checkoutRoutes = regularExisting(files.get(checkoutRoutesPath), checkoutRoutesPath);
  const providerCase = "    case 'PAYMENT_PROVIDER_UNCONFIGURED':";
  updates.set(checkoutRoutesPath, replaceOne(checkoutRoutes, providerCase,
    "    case 'STRIPE_CHECKOUT_PAUSED':" + eol(checkoutRoutes) + providerCase, checkoutRoutesPath));

  const webhookRoutes = regularExisting(files.get(webhookRoutesPath), webhookRoutesPath);
  const secretCase = "      if (err.message === 'WEBHOOK_SECRET_UNCONFIGURED') {";
  updates.set(webhookRoutesPath, replaceOne(webhookRoutes, secretCase,
    "      if (err.message === 'STRIPE_CONFIRMATION_PAUSED') {" + eol(webhookRoutes) +
    "        res.status(503).json({ error: { code: 'STRIPE_CONFIRMATION_PAUSED', message: 'Stripe confirmation is temporarily unavailable.' } });" + eol(webhookRoutes) +
    '        return;' + eol(webhookRoutes) +
    '      }' + eol(webhookRoutes) + secretCase, webhookRoutesPath));

  const schema = regularExisting(files.get(schemaPath), schemaPath);
  const unique = /^\s*@@unique\(\[aggregateType, aggregateId\]\)[ \t]*\r?\n/m;
  if (!unique.test(schema) || schema.match(/@@unique\(\[aggregateType, aggregateId\]\)/g)?.length !== 1) {
    throw new Error('Expected exactly one OutboxEvent global unique directive in schema.prisma. No files changed.');
  }
  updates.set(schemaPath, schema.replace(unique, eol(schema)));

  const packageText = regularExisting(files.get(packagePath), packagePath);
  const pkg = JSON.parse(packageText);
  if (typeof pkg.scripts?.test !== 'string' || pkg.scripts.test.includes(testPath.slice('apps/api/'.length))) {
    throw new Error('Unexpected test script in apps/api/package.json. No files changed.');
  }
  pkg.scripts.test += ' test/stripe-safety.test.ts';
  updates.set(packagePath, JSON.stringify(pkg, null, 2) + eol(packageText));

  for (const p of [migrationPath, testPath]) {
    if (fs.existsSync(files.get(p))) throw new Error('New Batch 20 target already exists; will not replace: ' + p);
  }
  updates.set(migrationPath, migration);
  updates.set(testPath, testFile);
  return { files, updates };
}

try {
  const { files, updates } = plan();
  console.log('EventHall Batch 20 safety interlock — targets:');
  for (const p of paths) console.log('  ' + p + (p === migrationPath || p === testPath ? ' (new)' : ' (existing)'));
  if (!force && !dryRun) throw new Error('Existing files require --force; no files written.');
  if (dryRun) {
    console.log('[DRY RUN] ' + (force ? 'Existing files will receive timestamped backups.' : 'Use --force to permit existing-file backups.') + ' Nothing written.');
    process.exit(0);
  }
  // Preflight and reserve all backup names before touching any file.
  const existing = paths.filter((p) => p !== migrationPath && p !== testPath);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backups = existing.map((p) => [p, files.get(p) + '.bak-' + stamp]);
  for (const [p, backup] of backups) {
    if (fs.existsSync(backup)) throw new Error('Backup path collision: ' + p);
  }
  for (const [p, backup] of backups) {
    fs.copyFileSync(files.get(p), backup, fs.constants.COPYFILE_EXCL);
    console.log('Backup: ' + path.relative(root, backup));
  }
  for (const p of paths) {
    const target = files.get(p);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, updates.get(p), { encoding: 'utf8', flag: p === migrationPath || p === testPath ? 'wx' : 'w' });
    console.log('Wrote: ' + p);
  }
  console.log('Batch 20 files applied. Live Stripe checkout and confirmation are paused; see limitations.');
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}