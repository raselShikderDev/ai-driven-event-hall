#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const root = fs.realpathSync(process.cwd());

// 1. Update packages/shared-types/src/webhooks.ts
const webhooksTypesPath = path.resolve(root, 'packages/shared-types/src/webhooks.ts');
if (fs.existsSync(webhooksTypesPath)) {
  let content = fs.readFileSync(webhooksTypesPath, 'utf8');
  content = content.replace(
    /action:\s*z\.enum\(\[[^\]]*\]\)/,
    "action: z.enum(['CONFIRMED', 'PAYMENT_EXCEPTION_UNCONFIRMED', 'IGNORED', 'DUPLICATE', 'PAYMENT_FAILED'])"
  );
  fs.writeFileSync(webhooksTypesPath, content, 'utf8');
  console.log('✅ Updated packages/shared-types/src/webhooks.ts action enum');
}

// 2. Fix stripe-webhook.service.ts null-checks on key-value parsing
const stripeServicePath = path.resolve(root, 'apps/api/src/modules/payments/stripe-webhook.service.ts');
if (fs.existsSync(stripeServicePath)) {
  let content = fs.readFileSync(stripeServicePath, 'utf8');
  content = content.replace(
    /if \(k === 't'\) timestamp = parseInt\(v, 10\);/g,
    "if (k === 't' && v) timestamp = parseInt(v, 10);"
  );
  content = content.replace(
    /if \(k === 'v1'\) signatures\.push\(v\);/g,
    "if (k === 'v1' && v) signatures.push(v);"
  );
  fs.writeFileSync(stripeServicePath, content, 'utf8');
  console.log('✅ Fixed strict null-checks in stripe-webhook.service.ts');
}

// 3. Fix portal-quotes.routes.ts unused import and Express 5 req.params.id typing
const portalQuotesPath = path.resolve(root, 'apps/api/src/modules/quotes/portal-quotes.routes.ts');
if (fs.existsSync(portalQuotesPath)) {
  let content = fs.readFileSync(portalQuotesPath, 'utf8');
  // Remove CustomerQuoteView import
  content = content.replace(/,\s*type\s+CustomerQuoteView/g, '');
  content = content.replace(/type\s+CustomerQuoteView,?\s*/g, '');

  // Safely cast req.params.id to string
  content = content.replace(
    /const data = await repository\.findWithReservationCustomer\(req\.params\.id\);/g,
    "const quoteId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;\n      if (!quoteId) {\n        res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Quote ID is required.' } });\n        return;\n      }\n      const data = await repository.findWithReservationCustomer(quoteId);"
  );
  content = content.replace(
    /const quoteId = req\.params\.id;/g,
    "const rawId = req.params.id;\n      const quoteId = Array.isArray(rawId) ? rawId[0] : rawId;\n      if (!quoteId) {\n        res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Quote ID is required.' } });\n        return;\n      }"
  );
  fs.writeFileSync(portalQuotesPath, content, 'utf8');
  console.log('✅ Fixed imports and param typings in portal-quotes.routes.ts');
}

// 4. Fix test/inquiries.test.ts delete operand type error
const inquiriesTestPath = path.resolve(root, 'apps/api/test/inquiries.test.ts');
if (fs.existsSync(inquiriesTestPath)) {
  let content = fs.readFileSync(inquiriesTestPath, 'utf8');
  content = content.replace(
    /delete\s+payload\.spaceSlug;/g,
    'delete (payload as Record<string, unknown>).spaceSlug;'
  );
  fs.writeFileSync(inquiriesTestPath, content, 'utf8');
  console.log('✅ Fixed delete operand in apps/api/test/inquiries.test.ts');
}

console.log('Build fixes applied.');
