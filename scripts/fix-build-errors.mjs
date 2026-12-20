#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const root = fs.realpathSync(process.cwd());

// 1. Remove ignoreDeprecations from all tsconfig files
const tsconfigPaths = [
  'tsconfig.json',
  'packages/database/tsconfig.json',
  'packages/shared-types/tsconfig.json',
  'apps/api/tsconfig.json',
  'apps/web/tsconfig.json',
  'apps/worker/tsconfig.json'
];

for (const rel of tsconfigPaths) {
  const full = path.resolve(root, rel);
  if (fs.existsSync(full)) {
    let content = fs.readFileSync(full, 'utf8');
    if (content.includes('ignoreDeprecations')) {
      content = content.replace(/[\r\n]*\s*"ignoreDeprecations"\s*:\s*"[^"]*",?/g, '');
      fs.writeFileSync(full, content, 'utf8');
      console.log(`✅ Removed ignoreDeprecations from ${rel}`);
    }
  }
}

// 2. Fix quote-view.ts digits undefined error
const quoteViewPath = path.resolve(root, 'apps/web/src/modules/portal-quotes/quote-view.ts');
if (fs.existsSync(quoteViewPath)) {
  let content = fs.readFileSync(quoteViewPath, 'utf8');
  content = content.replace(
    'const digits = format.resolvedOptions().maximumFractionDigits;',
    'const digits = format.resolvedOptions().maximumFractionDigits ?? 2;'
  );
  fs.writeFileSync(quoteViewPath, content, 'utf8');
  console.log('✅ Fixed maximumFractionDigits fallback in quote-view.ts');
}

// 3. Fix CSS warnings in StaffCalendarView.module.css and globals.css
const calendarCssPath = path.resolve(root, 'apps/web/src/modules/calendar/StaffCalendarView.module.css');
if (fs.existsSync(calendarCssPath)) {
  let content = fs.readFileSync(calendarCssPath, 'utf8');
  content = content.replace(/justify-content:\s*end;/g, 'justify-content: flex-end;');
  content = content.replace(/align-items:\s*start;/g, 'align-items: flex-start;');
  fs.writeFileSync(calendarCssPath, content, 'utf8');
  console.log('✅ Fixed autoprefixer properties in StaffCalendarView.module.css');
}

const globalsCssPath = path.resolve(root, 'apps/web/src/app/globals.css');
if (fs.existsSync(globalsCssPath)) {
  let content = fs.readFileSync(globalsCssPath, 'utf8');
  content = content.replace(/justify-content:\s*end;/g, 'justify-content: flex-end;');
  content = content.replace(/align-items:\s*start;/g, 'align-items: flex-start;');
  fs.writeFileSync(globalsCssPath, content, 'utf8');
  console.log('✅ Fixed autoprefixer properties in globals.css');
}

console.log('Build error fixes applied successfully.');