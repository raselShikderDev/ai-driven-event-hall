import axios from 'axios';
import {
  CalendarQuerySchema,
  CalendarResponseSchema,
  SpaceListResponseSchema,
  type CalendarQuery,
  type CalendarResponse,
  type Space
} from '@eventhall/shared-types';

// A read-only staff API client. Do not cache private calendar responses.
const api = axios.create({
  baseURL: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1',
  withCredentials: true,
  headers: { 'Cache-Control': 'no-store' }
});

export function buildCalendarQuery(fromDay: string, throughDay: string, spaceId?: string): CalendarQuery {
  function day(value: string): number {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Choose valid UTC dates.');
    const epoch = Date.parse(value + 'T00:00:00.000Z');
    if (!Number.isFinite(epoch) || new Date(epoch).toISOString().slice(0, 10) !== value) {
      throw new Error('Choose valid UTC dates.');
    }
    return epoch;
  }
  const startMs = day(fromDay);
  const endMs = day(throughDay) + 86_400_000;
  if (endMs <= startMs) throw new Error('The end date must be on or after the start date.');
  return CalendarQuerySchema.parse({
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
    ...(spaceId ? { spaceId } : {})
  });
}

export function calendarRequestError(error: unknown): string {
  if (axios.isAxiosError(error)) {
    if (error.response?.status === 401) return 'Sign in to view the staff calendar.';
    if (error.response?.status === 403) return 'Your account does not have staff calendar access.';
    if (!error.response) return 'Cannot reach the API. Check your connection and try again.';
    return 'Unable to load the calendar. Please try again.';
  }
  return error instanceof Error ? error.message : 'Unable to load the calendar.';
}

export async function loadCalendar(query: CalendarQuery): Promise<CalendarResponse> {
  const response = await api.get('/operations/calendar', { params: CalendarQuerySchema.parse(query) });
  return CalendarResponseSchema.parse(response.data);
}

export async function loadActiveSpaces(): Promise<Space[]> {
  const response = await api.get('/spaces');
  return SpaceListResponseSchema.parse(response.data).spaces;
}
