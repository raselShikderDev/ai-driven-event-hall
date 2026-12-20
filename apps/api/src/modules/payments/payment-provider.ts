import crypto from 'node:crypto';

export interface CreateProviderCheckoutParams {
  paymentId: string;
  reservationId: string;
  quoteId: string;
  amountMinor: number;
  currency: string;
  idempotencyKey: string;
  successUrl: string;
  cancelUrl: string;
}

export interface ProviderCheckoutResult {
  provider: string;
  providerSessionId: string;
  providerPaymentIntentId?: string | null;
  checkoutUrl: string;
}

export interface PaymentProviderAdapter {
  readonly name: string;
  createCheckoutSession(params: CreateProviderCheckoutParams): Promise<ProviderCheckoutResult>;
}

export const sandboxPaymentProvider: PaymentProviderAdapter = {
  name: 'sandbox',
  async createCheckoutSession(params: CreateProviderCheckoutParams): Promise<ProviderCheckoutResult> {
    const token = crypto.randomUUID();
    const providerSessionId = 'sbx_sess_' + token;
    const base = params.successUrl.split('?')[0] || 'http://localhost:3000/portal';
    return {
      provider: 'sandbox',
      providerSessionId,
      providerPaymentIntentId: null,
      checkoutUrl: base + '?sandbox_session=' + encodeURIComponent(providerSessionId)
    };
  }
};

export function createStripePaymentProvider(apiKey: string): PaymentProviderAdapter {
  return {
    name: 'stripe',
    async createCheckoutSession(params: CreateProviderCheckoutParams): Promise<ProviderCheckoutResult> {
      const url = 'https://api.stripe.com/v1/checkout/sessions';

      const formData = new URLSearchParams();
      formData.append('mode', 'payment');
      formData.append('success_url', params.successUrl);
      formData.append('cancel_url', params.cancelUrl);
      formData.append('client_reference_id', params.reservationId);
      formData.append('metadata[payment_id]', params.paymentId);
      formData.append('metadata[quote_id]', params.quoteId);
      formData.append('metadata[reservation_id]', params.reservationId);
      formData.append('line_items[0][price_data][currency]', params.currency.toLowerCase());
      formData.append('line_items[0][price_data][unit_amount]', params.amountMinor.toString());
      formData.append('line_items[0][price_data][product_data][name]', 'Venue Reservation Deposit');
      formData.append('line_items[0][quantity]', '1');

      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Authorization': 'Bearer ' + apiKey,
          'Content-Type': 'application/x-www-form-urlencoded',
          'Idempotency-Key': params.idempotencyKey
        },
        body: formData.toString()
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error('STRIPE_API_ERROR: ' + response.status + ' ' + errorText);
      }

      const data = (await response.json()) as any;
      if (!data.id || !data.url) {
        throw new Error('STRIPE_INVALID_SESSION_RESPONSE');
      }

      return {
        provider: 'stripe',
        providerSessionId: data.id,
        providerPaymentIntentId: data.payment_intent || null,
        checkoutUrl: data.url
      };
    }
  };
}

export function resolvePaymentProvider(env: NodeJS.ProcessEnv = process.env): PaymentProviderAdapter {
  const configured = (env.PAYMENT_PROVIDER || '').trim().toLowerCase();
  if (!configured || configured === 'unconfigured') {
    throw new Error('PAYMENT_PROVIDER_UNCONFIGURED');
  }
  if (configured === 'sandbox') {
    if (env.NODE_ENV === 'production') {
      throw new Error('SANDBOX_PROVIDER_FORBIDDEN_IN_PRODUCTION');
    }
    return sandboxPaymentProvider;
  }
  if (configured === 'stripe') {
    const stripeKey = (env.STRIPE_SECRET_KEY || '').trim();
    if (!stripeKey) {
      throw new Error('STRIPE_SECRET_KEY_UNCONFIGURED');
    }
    return createStripePaymentProvider(stripeKey);
  }
  throw new Error('UNSUPPORTED_PAYMENT_PROVIDER');
}

export function resolveWebAppOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env.WEB_APP_ORIGIN || '').trim();
  if (!raw) return 'http://localhost:3000';
  return raw.replace(/\/+$/, '');
}
