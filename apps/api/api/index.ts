// Vercel serverless entry for the EventHall Express API.
//
// Vercel's `@vercel/node` runtime calls an Express app as a `(req, res)`
// handler when it is the default export. This file lives in `apps/api/api/`
// (Vercel's serverless functions convention) so Vercel routes all HTTP
// requests through the Express app.
import { app } from '../src/app';

export default app;
