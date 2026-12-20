import express from 'express';
import { financeRouter } from './modules/finance/finance.routes';
import cookieParser from 'cookie-parser';
import { errorHandler, notFoundHandler } from './shared/errors';
import { healthRouter } from './modules/health/health.routes';
import { authRouter } from './modules/auth/auth.routes';
import { ownerRouter } from './modules/owner-staff/owner-staff.routes';
import { apiConfig } from './config';
import { spacesRouter } from './modules/spaces/spaces.routes';
import { inquiriesRouter } from './modules/inquiries/inquiries.routes';
import { operationsInquiriesRouter } from './modules/operations-inquiries/operations-inquiries.routes';
import { operationsQuotesRouter } from './modules/quotes/quotes.routes';
import { portalQuotesRouter } from './modules/quotes/portal-quotes.routes';
import { portalPaymentsRouter } from './modules/payments/payments.routes';
import { operationsCalendarRouter } from './modules/operations/calendar.routes';
import { paymentWebhookRouter } from './modules/payments/webhook.routes';

export const app = express();

app.disable('x-powered-by');
app.use('/api/v1/webhooks/payment-provider', express.raw({ type: 'application/json' }));
app.use('/api/v1/webhooks/payment-provider', paymentWebhookRouter);
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser(apiConfig.cookieSecret));

app.use('/api/v1/health', healthRouter);
app.use('/api/v1/auth', authRouter);
app.use('/api/v1/owner', ownerRouter);
app.use('/api/v1/spaces', spacesRouter);
app.use('/api/v1/inquiries', inquiriesRouter);
app.use('/api/v1/operations/inquiries', operationsInquiriesRouter);
app.use('/api/v1/operations/quotes', operationsQuotesRouter);
app.use('/api/v1/portal/me/quotes', portalQuotesRouter);

app.use('/api/v1/portal/me/payments', portalPaymentsRouter);
app.use('/api/v1/operations/calendar', operationsCalendarRouter);
app.use('/api/v1/operations/finance', financeRouter);
app.use(notFoundHandler);
app.use(errorHandler);
