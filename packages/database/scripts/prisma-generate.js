// Cross-platform Prisma generate wrapper.
//
// `prisma generate` requires `DATABASE_URL` to be present because the schema
// declares `url = env("DATABASE_URL")`. Prisma does not connect to the database
// during generate, so a placeholder value is sufficient for CI/build
// environments (Vercel, Render) that have no local `.env`. The real connection
// string is provided at runtime via the platform environment.
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://generate:generate@localhost:5432/generate';

const { spawnSync } = require('node:child_process');
const result = spawnSync('npx', ['prisma', 'generate', '--schema=prisma/schema.prisma'], {
  stdio: 'inherit',
  shell: process.platform === 'win32'
});
process.exit(result.status ?? 1);
