'use client';

import { useEffect } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import type { AppDispatch, RootState } from '@/lib/store';
import { loadPortalQuote } from './portal-quotes.slice';
import { describeQuoteState, formatMinorAmount, formatUtc } from './quote-view';
import styles from './QuoteReview.module.css';

export function QuoteReview({ quoteId }: { quoteId: string }) {
  const dispatch = useDispatch<AppDispatch>();
  const state = useSelector((root: RootState) => root.portalQuote);
  useEffect(() => { void dispatch(loadPortalQuote(quoteId)); }, [dispatch, quoteId]);
  const quote = state.requestedId === quoteId ? state.quote : null;
  const loading = state.requestedId !== quoteId || state.loading;
  const error = state.requestedId === quoteId ? state.error : null;

  return <main className={styles.page}>
    <div className={styles.eyebrow}>EVENTHALL / CUSTOMER PORTAL</div>
    <header className={styles.header}>
      <h1>Review your quote</h1>
      <p>Check the quoted services and terms. A quote is not a confirmed reservation.</p>
    </header>
    {loading && <div className={styles.card} role="status" aria-live="polite">Loading your quote…</div>}
    {!loading && error && <div className={styles.error} role="alert">
      <p>{error}</p>
      <button type="button" onClick={() => { void dispatch(loadPortalQuote(quoteId)); }}>Try again</button>
    </div>}
    {!loading && !error && quote && <>
      <section className={styles.card} aria-label="Quote status">
        <div className={styles.top}>
          <div><span className={styles.label}>VERSION</span><h2>Quote {quote.version}</h2></div>
          <span className={styles.badge}>{quote.status.replaceAll('_', ' ')}</span>
        </div>
        <p className={styles.notice} role="status">{describeQuoteState(quote)}</p>
        <div className={styles.dates}>
          <div><span className={styles.label}>ISSUED</span><strong>{formatUtc(quote.createdAt)}</strong></div>
          <div><span className={styles.label}>EXPIRES</span><strong>{quote.expiresAt ? formatUtc(quote.expiresAt) : 'Not set'}</strong></div>
        </div>
      </section>
      <section className={styles.card} aria-labelledby="line-items-title">
        <h2 id="line-items-title">Quoted items</h2>
        <ul className={styles.items}>
          {quote.lines.map((line) => <li key={line.code} className={styles.item}>
            <div><strong>{line.description}</strong><span>{line.quantity} × {formatMinorAmount(line.unitPriceMinor, quote.currency)}</span></div>
            <strong>{formatMinorAmount(line.amountMinor, quote.currency)}</strong>
          </li>)}
        </ul>
        <dl className={styles.totals}>
          <div><dt>Quoted subtotal</dt><dd>{formatMinorAmount(quote.subtotalMinor, quote.currency)}</dd></div>
          <div><dt>Deposit required as quoted</dt><dd>{formatMinorAmount(quote.depositRequiredMinor, quote.currency)}</dd></div>
        </dl>
        <p className={styles.small}>Amounts are read from the server. This screen does not initiate payment.</p>
      </section>
      <section className={styles.card} aria-labelledby="terms-title">
        <h2 id="terms-title">Terms for this quote version</h2>
        <div className={styles.terms}>{quote.termsContent}</div>
      </section>
    </>}
  </main>;
}
