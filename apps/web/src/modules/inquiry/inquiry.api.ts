import axios, { type AxiosInstance } from 'axios';
import {
  normalizeInquiryResponse,
  type InquiryApiPayload,
  type InquirySpaceOption,
  type InquirySubmissionResult
} from './inquiry.schema';

export interface InquiryApiError {
  status: number | null;
  code: string;
  message: string;
  retryable: boolean;
  fieldErrors?: Record<string, string>;
}

export type InquiryHttpClient = Pick<AxiosInstance, 'get' | 'post'>;

function resolveApiBaseUrl(): string {
  const raw = process.env.NEXT_PUBLIC_API_BASE_URL || process.env.NEXT_PUBLIC_API_URL || '';
  return raw.replace(/\/+$/, '');
}

export const inquiryAxiosClient: AxiosInstance = axios.create({
  baseURL: resolveApiBaseUrl(),
  withCredentials: true,
  timeout: 15000,
  headers: {
    'Content-Type': 'application/json'
  }
});

export function toInquiryApiError(err: unknown): InquiryApiError {
  if (axios.isAxiosError(err)) {
    if (!err.response) {
      return {
        status: null,
        code: 'NETWORK_ERROR',
        message:
          'Could not reach the EventHall server. Your form details are preserved—please retry in a moment.',
        retryable: true
      };
    }

    const status = err.response.status;
    const body = err.response.data as {
      error?: { code?: string; message?: string; fieldErrors?: Record<string, string[]> };
    } | undefined;
    const code = body?.error?.code || 'REQUEST_FAILED';
    const rawMessage = body?.error?.message;

    const fieldErrors: Record<string, string> = {};
    if (body?.error?.fieldErrors) {
      for (const [key, messages] of Object.entries(body.error.fieldErrors)) {
        if (Array.isArray(messages) && typeof messages[0] === 'string') {
          fieldErrors[key] = messages[0];
        }
      }
    }

    if (status === 409) {
      return {
        status,
        code,
        message:
          rawMessage ||
          'This submission conflicts with an earlier request key. Please review your entries and submit again.',
        retryable: false,
        fieldErrors: Object.keys(fieldErrors).length ? fieldErrors : undefined
      };
    }

    if (status === 400 || status === 422) {
      return {
        status,
        code,
        message:
          rawMessage || 'Please review the highlighted inquiry fields and try again.',
        retryable: false,
        fieldErrors: Object.keys(fieldErrors).length ? fieldErrors : undefined
      };
    }

    return {
      status,
      code,
      message:
        rawMessage ||
        'The server could not complete your inquiry right now. Your details are saved on this page—please retry.',
      retryable: status >= 500
    };
  }

  return {
    status: null,
    code: 'UNEXPECTED_ERROR',
    message: err instanceof Error ? err.message : 'An unexpected error occurred.',
    retryable: false
  };
}

export async function fetchInquirySpaces(
  client: InquiryHttpClient = inquiryAxiosClient
): Promise<InquirySpaceOption[]> {
  const response = await client.get<{ spaces?: InquirySpaceOption[] }>('/api/v1/spaces');
  return Array.isArray(response.data?.spaces) ? response.data.spaces : [];
}

export async function submitInquiryRequest(
  payload: InquiryApiPayload,
  idempotencyKey: string,
  client: InquiryHttpClient = inquiryAxiosClient
): Promise<InquirySubmissionResult> {
  const response = await client.post('/api/v1/inquiries', payload, {
    headers: {
      'Idempotency-Key': idempotencyKey
    }
  });
  return normalizeInquiryResponse(response.data);
}
