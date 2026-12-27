import dotenv from 'dotenv';
import path from 'node:path';
import { z } from 'zod';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const ApiConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_HOST: z.string().min(1).default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  JWT_SECRET: z.string().min(16).default('local-dev-jwt-secret-min-16-characters-required'),
  JWT_EXPIRES_IN: z.string().default('8h'),
  COOKIE_SECRET: z.string().min(16).default('local-dev-cookie-secret-min-16-chars-req'),
  COOKIE_NAME: z.string().default('eh_auth_token'),
  // Allowed origin for cross-origin cookie-authenticated requests from the web frontend.
  // Must be set to the Vercel frontend origin in production (e.g. https://eventhall.vercel.app).
  CORS_ORIGIN: z.string().optional()
});

const parsed = ApiConfigSchema.safeParse({
  ...process.env,
  API_PORT: process.env.PORT ?? process.env.API_PORT,
  API_HOST: process.env.API_HOST ?? '0.0.0.0'
});
if (!parsed.success) {
  throw new Error('Invalid API configuration: ' + parsed.error.message);
}

export const apiConfig = {
  environment: parsed.data.NODE_ENV,
  host: parsed.data.API_HOST,
  port: parsed.data.API_PORT,
  jwtSecret: parsed.data.JWT_SECRET,
  jwtExpiresIn: parsed.data.JWT_EXPIRES_IN,
  cookieSecret: parsed.data.COOKIE_SECRET,
  cookieName: parsed.data.COOKIE_NAME,
  corsOrigin: parsed.data.CORS_ORIGIN,
  isProduction: parsed.data.NODE_ENV === 'production'
} as const;
