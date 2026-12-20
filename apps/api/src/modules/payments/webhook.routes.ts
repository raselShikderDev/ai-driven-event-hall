import { Router, type Request, type Response } from 'express';
import {
  processStripeWebhook,
  prismaWebhookRepository,
  type WebhookHandlerRepository
} from './stripe-webhook.service';

export function createPaymentWebhookRouter(repo: WebhookHandlerRepository = prismaWebhookRepository): Router {
  const router = Router();

  router.post('/', async (req: Request, res: Response) => {
    try {
      const sigHeader = req.header('stripe-signature');
      const secret = process.env.STRIPE_WEBHOOK_SECRET || '';

      // The body must be raw Buffer captured by express.raw()
      const rawBody = req.body;
      if (!rawBody || (!Buffer.isBuffer(rawBody) && typeof rawBody !== 'string')) {
        res.status(400).json({ error: { code: 'MISSING_RAW_BODY', message: 'Webhook endpoint requires raw body payload.' } });
        return;
      }

      const result = await processStripeWebhook(rawBody, sigHeader, secret, repo);
      res.status(200).json(result);
    } catch (err: any) {
      if (err.message === 'MISSING_SIGNATURE' || err.message === 'INVALID_SIGNATURE' || err.message === 'SIGNATURE_TIMESTAMP_OUT_OF_TOLERANCE') {
        res.status(400).json({ error: { code: 'BAD_SIGNATURE', message: err.message } });
        return;
      }
      if (err.message === 'STRIPE_CONFIRMATION_PAUSED') {
        res.status(503).json({ error: { code: 'STRIPE_CONFIRMATION_PAUSED', message: 'Stripe confirmation is temporarily unavailable.' } });
        return;
      }
      if (err.message === 'WEBHOOK_SECRET_UNCONFIGURED') {
        res.status(503).json({ error: { code: 'WEBHOOK_UNCONFIGURED', message: 'Stripe webhook secret is not configured.' } });
        return;
      }
      res.status(500).json({ error: { code: 'WEBHOOK_PROCESSING_ERROR', message: err.message || 'Internal error' } });
    }
  });

  return router;
}

export const paymentWebhookRouter = createPaymentWebhookRouter();
