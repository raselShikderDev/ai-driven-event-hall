import axios from 'axios';
import { z } from 'zod';
import { QuoteResponseSchema, type QuoteResponse } from '@eventhall/shared-types';

const QuoteIdSchema = z.string().uuid();
const api = axios.create({
  baseURL: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1',
  withCredentials: true,
  headers: { 'Cache-Control': 'no-store' }
});

export async function fetchCustomerQuote(quoteId: string): Promise<QuoteResponse> {
  const id = QuoteIdSchema.parse(quoteId);
  const response = await api.get('/portal/me/quotes/' + encodeURIComponent(id));
  return QuoteResponseSchema.parse(response.data?.quote);
}

export function quoteRequestError(error: unknown): string {
  if (axios.isAxiosError(error)) {
    switch (error.response?.status) {
      case 401: return 'Sign in to review this quote.';
      case 403: return 'This quote is not available to your account.';
      case 404: return 'This quote could not be found.';
      default: return error.response
        ? 'Quote could not be loaded. Try again.'
        : 'Cannot reach the API. Check your connection and try again.';
    }
  }
  if (error instanceof z.ZodError) return 'The quote response was invalid. Contact venue staff.';
  return 'Quote could not be loaded. Try again.';
}
