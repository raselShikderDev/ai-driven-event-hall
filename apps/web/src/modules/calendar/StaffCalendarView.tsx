'use client';

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import type { CalendarEvent } from '@eventhall/shared-types';
import type { AppDispatch, RootState } from '@/lib/store';
import { buildCalendarQuery } from './calendar.api';
import { fetchCalendarSpaces, fetchStaffCalendar } from './calendar.slice';
import styles from './StaffCalendarView.module.css';

const STATUS_LABELS: Record<CalendarEvent['status'], string> = {
  HELD: 'Held', AWAITING_PAYMENT: 'Awaiting payment', CONFIRMED: 'Confirmed',
  CANCELED: 'Canceled', COMPLETED: 'Completed', EXPIRED: 'Expired'
};

function todayUtc(): string { return new Date().toISOString().slice(0, 10); }

function displayZone(): string {
  const configured = process.env.NEXT_PUBLIC_VENUE_TIME_ZONE?.trim();
  if (!configured) return 'UTC';
  try { new Intl.DateTimeFormat('en', { timeZone: configured }); return configured; }
  catch { return 'UTC'; }
}

export function StaffCalendarView() {
  const dispatch = useDispatch<AppDispatch>();
  const calendar = useSelector((state: RootState) => state.staffCalendar);
  const [fromDay, setFromDay] = useState(todayUtc);
  const [throughDay, setThroughDay] = useState(todayUtc);
  const [spaceId, setSpaceId] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const zone = useMemo(displayZone, []);
  const formatted = useMemo(() => new Intl.DateTimeFormat('en', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: zone
  }), [zone]);
  const sortedEvents = useMemo(() => [...calendar.events].sort((a, b) =>
    new Date(a.start).getTime() - new Date(b.start).getTime()), [calendar.events]);

  function refresh(start: string, end: string, space: string): void {
    try {
      const query = buildCalendarQuery(start, end, space || undefined);
      setInputError(null);
      void dispatch(fetchStaffCalendar(query));
    } catch (error) {
      setInputError(error instanceof Error ? error.message : 'Choose valid dates.');
    }
  }

  useEffect(() => {
    void dispatch(fetchCalendarSpaces());
    refresh(fromDay, throughDay, '');
    // Initial load only; filters require an explicit Apply action.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dispatch]);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    refresh(fromDay, throughDay, spaceId);
  }

  return <main className={styles.page}>
    <div className={styles.eyebrow}>EVENTHALL / OPERATIONS</div>
    <header className={styles.header}>
      <div>
        <h1>Staff calendar</h1>
        <p>Review room allocations and setup windows. Only the API determines availability.</p>
      </div>
      <span className={styles.zone}>Displayed in {zone}</span>
    </header>
    <form className={styles.filters} onSubmit={submit} aria-label="Calendar filters">
      <div className={styles.field}>
        <label htmlFor="calendar-from">From (UTC date)</label>
        <input id="calendar-from" type="date" required value={fromDay} onChange={(event) => setFromDay(event.target.value)} />
      </div>
      <div className={styles.field}>
        <label htmlFor="calendar-through">Through (UTC date)</label>
        <input id="calendar-through" type="date" required min={fromDay} value={throughDay} onChange={(event) => setThroughDay(event.target.value)} />
      </div>
      <div className={styles.field}>
        <label htmlFor="calendar-space">Space</label>
        <select id="calendar-space" value={spaceId} onChange={(event) => setSpaceId(event.target.value)}>
          <option value="">All spaces</option>
          {calendar.spaces.map((space) => <option key={space.id} value={space.id}>{space.name}</option>)}
        </select>
      </div>
      <button type="submit" disabled={calendar.loading}>{calendar.loading ? 'Loading…' : 'Apply filters'}</button>
    </form>
    {inputError && <p className={styles.error} role="alert">{inputError}</p>}
    {calendar.spaceError && <p className={styles.notice} role="status">{calendar.spaceError}</p>}
    {calendar.error && <div className={styles.error} role="alert">
      <strong>{calendar.error}</strong>
      {calendar.events.length > 0 && <p>Previously loaded events are shown below; they may be out of date.</p>}
      <button type="button" onClick={() => refresh(fromDay, throughDay, spaceId)}>Retry</button>
    </div>}
    <section className={styles.summary} aria-live="polite" aria-label="Calendar summary">
      <div><span className={styles.number}>{sortedEvents.length}</span><span>Events in range</span></div>
      <div><span className={styles.number}>{sortedEvents.filter((event) => event.status === 'CONFIRMED').length}</span><span>Confirmed</span></div>
      <div><span className={styles.number}>{calendar.turnaroundMinutes === null ? '—' : calendar.turnaroundMinutes}</span><span>Buffer minutes reported by API</span></div>
    </section>
    <section aria-label="Scheduled events">
      <div className={styles.sectionHead}><h2>Allocations</h2><span>{calendar.loading ? 'Refreshing…' : 'Read-only view'}</span></div>
      {calendar.loading && calendar.lastQuery && <p role="status">Loading calendar…</p>}
      {!calendar.loading && !calendar.error && sortedEvents.length === 0 &&
        <p className={styles.empty}>No allocations were returned for this range. This is not a booking availability guarantee.</p>}
      <div className={styles.list}>
        {sortedEvents.map((event) => <article className={styles.event} key={event.id}>
          <div className={styles.eventTop}>
            <div><span className={styles.space}>{event.spaceName}</span><h3>{event.referenceNumber}</h3></div>
            <span className={styles.badge} data-status={event.status}>{STATUS_LABELS[event.status]}</span>
          </div>
          <dl className={styles.details}>
            <div><dt>Event window</dt><dd>{formatted.format(new Date(event.start))} – {formatted.format(new Date(event.end))}</dd></div>
            <div><dt>Setup / turnover window</dt><dd>{formatted.format(new Date(event.bufferStart))} – {formatted.format(new Date(event.bufferEnd))}</dd></div>
            <div><dt>Customer</dt><dd>{event.customerName} · {event.customerEmail}</dd></div>
            <div><dt>Guests</dt><dd>{event.guestCount}</dd></div>
          </dl>
        </article>)}
      </div>
    </section>
  </main>;
}
