#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const root = fs.realpathSync(process.cwd());

function resolveSafe(rel) {
  return path.resolve(root, ...rel.split(/[\\/]+/));
}

// 1. Update packages/shared-types/src/webhooks.ts to include PAYMENT_EXCEPTION_UNCONFIRMED
const webhooksTypesPath = resolveSafe('packages/shared-types/src/webhooks.ts');
if (fs.existsSync(webhooksTypesPath)) {
  let content = fs.readFileSync(webhooksTypesPath, 'utf8');
  if (!content.includes('PAYMENT_EXCEPTION_UNCONFIRMED')) {
    content = content.replace(
      "z.enum(['CONFIRMED', 'DUPLICATE', 'IGNORED', 'FAILED'])",
      "z.enum(['CONFIRMED', 'PAYMENT_EXCEPTION_UNCONFIRMED', 'DUPLICATE', 'IGNORED', 'FAILED'])"
    );
    fs.writeFileSync(webhooksTypesPath, content, 'utf8');
    console.log('✅ Updated packages/shared-types/src/webhooks.ts with PAYMENT_EXCEPTION_UNCONFIRMED');
  }
}

// 2. Update stripe-webhook.service.ts to defensively handle outcome?.action || 'CONFIRMED'
const webhookServicePath = resolveSafe('apps/api/src/modules/payments/stripe-webhook.service.ts');
if (fs.existsSync(webhookServicePath)) {
  let content = fs.readFileSync(webhookServicePath, 'utf8');
  content = content.replace(
    'confirmationAction = outcome.action;',
    "confirmationAction = outcome?.action || 'CONFIRMED';"
  );
  fs.writeFileSync(webhookServicePath, content, 'utf8');
  console.log('✅ Updated apps/api/src/modules/payments/stripe-webhook.service.ts to handle optional outcome safely');
}

// 3. Update apps/api/test/stripe-webhook.test.ts mock repository to return { action: 'CONFIRMED' }
const webhookTestPath = resolveSafe('apps/api/test/stripe-webhook.test.ts');
if (fs.existsSync(webhookTestPath)) {
  let content = fs.readFileSync(webhookTestPath, 'utf8');
  content = content.replace(
    /async confirmReservationAndPayment\([^)]*\)\s*\{[\s\S]*?confirmed = true;\s*\}/,
    `async confirmReservationAndPayment() {
      confirmed = true;
      return { action: 'CONFIRMED' as const };
    }`
  );
  fs.writeFileSync(webhookTestPath, content, 'utf8');
  console.log('✅ Updated apps/api/test/stripe-webhook.test.ts mock repository return shape');
}

console.log('Fix applied successfully.');