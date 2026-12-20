'use client';

import React, { useEffect, useId, useMemo, useState } from 'react';
import Link from 'next/link';
import { useDispatch, useSelector } from 'react-redux';
import type { ThunkDispatch } from '@reduxjs/toolkit';
import styles from './InquiryForm.module.css';
import {
  EVENT_TYPE_OPTIONS,
  InquiryFormSchema,
  buildInquiryPayload,
  computePayloadFingerprint,
  type InquiryFormValues
} from './inquiry.schema';
import {
  clearInquiryError,
  initialInquiryState,
  loadInquirySpaces,
  prepareSubmissionAttempt,
  resetInquiryFlow,
  resolveIdempotencyKeyForAttempt,
  submitInquiry,
  type InquiryState
} from './inquiry.slice';

export interface InquiryFormProps {
  initialSpaceSlug?: string;
  initialStart?: string;
  initialEnd?: string;
}

type InquiryDispatch = ThunkDispatch<{ inquiry?: InquiryState }, unknown, { type: string }>;

function parseInitialDate(isoLike?: string): string {
  if (!isoLike) return '';
  const date = new Date(isoLike);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
}

function parseInitialTime(isoLike?: string): string {
  if (!isoLike) return '';
  const date = new Date(isoLike);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return pad(date.getHours()) + ':' + pad(date.getMinutes());
}

function createInitialValues(props: InquiryFormProps): InquiryFormValues {
  return {
    spaceSlug: props.initialSpaceSlug || '',
    eventType: '',
    eventDate: parseInitialDate(props.initialStart),
    startTime: parseInitialTime(props.initialStart),
    endTime: parseInitialTime(props.initialEnd),
    guestCount: 50,
    contactName: '',
    contactEmail: '',
    contactPhone: '',
    eventDescription: '',
    termsAccepted: false,
    marketingConsent: false,
    companyWebsite: ''
  };
}

export function InquiryForm(props: InquiryFormProps) {
  const baseId = useId();
  const dispatch = useDispatch<InquiryDispatch>();
  const inquiryState =
    useSelector((state: { inquiry?: InquiryState }) => state?.inquiry) ?? initialInquiryState;

  const [values, setValues] = useState<InquiryFormValues>(() => createInitialValues(props));
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formNoticeError, setFormNoticeError] = useState<string | null>(null);

  useEffect(() => {
    if (inquiryState.spacesStatus === 'idle') {
      void dispatch(loadInquirySpaces());
    }
  }, [dispatch, inquiryState.spacesStatus]);

  const selectedSpace = useMemo(
    () => inquiryState.spaces.find((item) => item.slug === values.spaceSlug) || null,
    [inquiryState.spaces, values.spaceSlug]
  );

  const maxCapacity = selectedSpace
    ? Math.max(selectedSpace.capacitySeated, selectedSpace.capacityStanding)
    : null;
  const capacityExceeded =
    maxCapacity !== null && Number.isFinite(values.guestCount) && values.guestCount > maxCapacity;

  function updateField<K extends keyof InquiryFormValues>(key: K, nextValue: InquiryFormValues[K]) {
    setValues((prev) => ({ ...prev, [key]: nextValue }));
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });
    setFormNoticeError(null);
    if (inquiryState.error) {
      dispatch(clearInquiryError());
    }
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormNoticeError(null);

    const parsed = InquiryFormSchema.safeParse(values);
    if (!parsed.success) {
      const nextErrors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const fieldKey = String(issue.path[0] || 'form');
        if (!nextErrors[fieldKey]) {
          nextErrors[fieldKey] = issue.message;
        }
      }
      setFieldErrors(nextErrors);
      setFormNoticeError('Please fix the highlighted fields before submitting your inquiry.');
      return;
    }

    setFieldErrors({});
    const payload = buildInquiryPayload(parsed.data);
    const fingerprint = computePayloadFingerprint(payload);
    const attempt = resolveIdempotencyKeyForAttempt(inquiryState, fingerprint);

    dispatch(prepareSubmissionAttempt(attempt));
    await dispatch(
      submitInquiry({
        payload,
        idempotencyKey: attempt.idempotencyKey,
        fingerprint: attempt.fingerprint
      })
    );
  }

  function handleReset() {
    dispatch(resetInquiryFlow());
    setValues(createInitialValues(props));
    setFieldErrors({});
    setFormNoticeError(null);
  }

  const serverFieldErrors = inquiryState.error?.fieldErrors || {};
  const mergedErrors: Record<string, string> = { ...serverFieldErrors, ...fieldErrors };
  const isSubmitting = inquiryState.submitStatus === 'submitting';

  if (inquiryState.submitStatus === 'succeeded' && inquiryState.submissionResult) {
    const result = inquiryState.submissionResult;
    const overlapWarning = result.availability === 'overlap';
    return (
      <main className={styles.page}>
        <section className={styles.successCard} aria-live="polite">
          <p className={styles.eyebrow}>Inquiry Received</p>
          <h1 className={styles.title}>Thank you, {values.contactName}.</h1>
          <p>
            Your inquiry has been logged for staff review. Please keep your reference number for
            follow-up:
          </p>
          <div className={styles.referenceBox}>{result.reference}</div>
          <p>
            <strong>Important:</strong> An inquiry does not hold or reserve a date. A booking is
            only confirmed after our staff issues a quote, you accept the terms, and all
            venue approval and deposit rules are met.
          </p>
          {overlapWarning ? (
            <p>
              The window you requested currently shows an availability overlap. Our staff will
              review options and reach out with alternative rooms or times without sharing any
              other customer details.
            </p>
          ) : null}
          <div className={styles.actions}>
            <button type="button" className={styles.secondaryButton} onClick={handleReset}>
              Submit another inquiry
            </button>
            <Link href="/spaces" className={styles.link}>
              Browse event spaces
            </Link>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <p className={styles.eyebrow}>EventHall Inquiries</p>
        <h1 className={styles.title}>Request an Event Quote &amp; Availability Review</h1>
        <p className={styles.subtitle}>
          Tell us about your event and preferred schedule. Our team will review your request and
          follow up with next steps.
        </p>
      </header>

      <div className={styles.notice} role="note">
        <strong>Please note:</strong> Submitting an inquiry does not reserve or hold a date.
        Pricing, deposit terms, and turnaround rules are confirmed only when staff issues an
        itemized quote.
      </div>

      {(formNoticeError || inquiryState.error) && (
        <div className={styles.alertError} role="alert" aria-live="assertive">
          <strong>Unable to submit inquiry: </strong>
          {inquiryState.error?.message || formNoticeError}
        </div>
      )}

      <form className={styles.card} onSubmit={handleSubmit} noValidate>
        <div className={styles.honeypot} aria-hidden="true">
          <label htmlFor={baseId + '-companyWebsite'}>Company website</label>
          <input
            id={baseId + '-companyWebsite'}
            name="companyWebsite"
            type="text"
            tabIndex={-1}
            autoComplete="off"
            value={values.companyWebsite}
            onChange={(e) => updateField('companyWebsite', e.target.value)}
          />
        </div>

        <fieldset className={styles.fieldset}>
          <legend className={styles.legend}>1. Event &amp; Space Preferences</legend>
          <div className={styles.grid}>
            <div className={styles.field}>
              <label className={styles.label} htmlFor={baseId + '-spaceSlug'}>
                Preferred Space (Optional)
              </label>
              <select
                id={baseId + '-spaceSlug'}
                className={styles.select}
                value={values.spaceSlug}
                onChange={(e) => updateField('spaceSlug', e.target.value)}
              >
                <option value="">Not sure yet — recommend a space</option>
                {inquiryState.spaces.map((space) => (
                  <option key={space.id} value={space.slug}>
                    {space.name} (up to {Math.max(space.capacitySeated, space.capacityStanding)} guests)
                  </option>
                ))}
              </select>
              {inquiryState.spacesStatus === 'failed' ? (
                <span className={styles.hint}>
                  Space list unavailable right now; you can still submit a general inquiry.
                </span>
              ) : null}
            </div>

            <div className={styles.field}>
              <label className={styles.label} htmlFor={baseId + '-eventType'}>
                Event Type<span className={styles.requiredMark}>*</span>
              </label>
              <select
                id={baseId + '-eventType'}
                className={styles.select + (mergedErrors.eventType ? ' ' + styles.inputError : '')}
                value={values.eventType}
                aria-invalid={Boolean(mergedErrors.eventType)}
                aria-describedby={mergedErrors.eventType ? baseId + '-eventType-err' : undefined}
                onChange={(e) => updateField('eventType', e.target.value)}
                required
              >
                <option value="">Select event type...</option>
                {EVENT_TYPE_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
              {mergedErrors.eventType ? (
                <span id={baseId + '-eventType-err'} className={styles.fieldError}>
                  {mergedErrors.eventType}
                </span>
              ) : null}
            </div>

            <div className={styles.field}>
              <label className={styles.label} htmlFor={baseId + '-eventDate'}>
                Preferred Date<span className={styles.requiredMark}>*</span>
              </label>
              <input
                id={baseId + '-eventDate'}
                type="date"
                className={styles.input + (mergedErrors.eventDate ? ' ' + styles.inputError : '')}
                value={values.eventDate}
                aria-invalid={Boolean(mergedErrors.eventDate)}
                aria-describedby={mergedErrors.eventDate ? baseId + '-eventDate-err' : undefined}
                onChange={(e) => updateField('eventDate', e.target.value)}
                required
              />
              {mergedErrors.eventDate ? (
                <span id={baseId + '-eventDate-err'} className={styles.fieldError}>
                  {mergedErrors.eventDate}
                </span>
              ) : null}
            </div>

            <div className={styles.field}>
              <label className={styles.label} htmlFor={baseId + '-guestCount'}>
                Estimated Guest Count<span className={styles.requiredMark}>*</span>
              </label>
              <input
                id={baseId + '-guestCount'}
                type="number"
                min={1}
                max={50000}
                className={styles.input + (mergedErrors.guestCount ? ' ' + styles.inputError : '')}
                value={values.guestCount}
                aria-invalid={Boolean(mergedErrors.guestCount)}
                aria-describedby={mergedErrors.guestCount ? baseId + '-guestCount-err' : undefined}
                onChange={(e) => updateField('guestCount', Number(e.target.value))}
                required
              />
              {capacityExceeded && selectedSpace ? (
                <span className={styles.warningHint}>
                  {selectedSpace.name} holds up to {maxCapacity} guests; consider selecting a
                  larger room or clearing the space selection.
                </span>
              ) : null}
              {mergedErrors.guestCount ? (
                <span id={baseId + '-guestCount-err'} className={styles.fieldError}>
                  {mergedErrors.guestCount}
                </span>
              ) : null}
            </div>

            <div className={styles.field}>
              <label className={styles.label} htmlFor={baseId + '-startTime'}>
                Start Time (Local)<span className={styles.requiredMark}>*</span>
              </label>
              <input
                id={baseId + '-startTime'}
                type="time"
                className={styles.input + (mergedErrors.startTime ? ' ' + styles.inputError : '')}
                value={values.startTime}
                aria-invalid={Boolean(mergedErrors.startTime)}
                aria-describedby={mergedErrors.startTime ? baseId + '-startTime-err' : undefined}
                onChange={(e) => updateField('startTime', e.target.value)}
                required
              />
              {mergedErrors.startTime ? (
                <span id={baseId + '-startTime-err'} className={styles.fieldError}>
                  {mergedErrors.startTime}
                </span>
              ) : null}
            </div>

            <div className={styles.field}>
              <label className={styles.label} htmlFor={baseId + '-endTime'}>
                End Time (Local)<span className={styles.requiredMark}>*</span>
              </label>
              <input
                id={baseId + '-endTime'}
                type="time"
                className={styles.input + (mergedErrors.endTime ? ' ' + styles.inputError : '')}
                value={values.endTime}
                aria-invalid={Boolean(mergedErrors.endTime)}
                aria-describedby={mergedErrors.endTime ? baseId + '-endTime-err' : undefined}
                onChange={(e) => updateField('endTime', e.target.value)}
                required
              />
              {mergedErrors.endTime ? (
                <span id={baseId + '-endTime-err'} className={styles.fieldError}>
                  {mergedErrors.endTime}
                </span>
              ) : null}
            </div>

            <div className={styles.field + ' ' + styles.fullWidth}>
              <label className={styles.label} htmlFor={baseId + '-eventDescription'}>
                Event Details &amp; Requirements<span className={styles.requiredMark}>*</span>
              </label>
              <textarea
                id={baseId + '-eventDescription'}
                className={
                  styles.textarea + (mergedErrors.eventDescription ? ' ' + styles.inputError : '')
                }
                placeholder="Share seating style, catering needs, AV setup, or flexible dates..."
                value={values.eventDescription}
                aria-invalid={Boolean(mergedErrors.eventDescription)}
                aria-describedby={
                  mergedErrors.eventDescription ? baseId + '-eventDescription-err' : undefined
                }
                onChange={(e) => updateField('eventDescription', e.target.value)}
                required
              />
              {mergedErrors.eventDescription ? (
                <span id={baseId + '-eventDescription-err'} className={styles.fieldError}>
                  {mergedErrors.eventDescription}
                </span>
              ) : null}
            </div>
          </div>
        </fieldset>

        <fieldset className={styles.fieldset}>
          <legend className={styles.legend}>2. Contact Information</legend>
          <div className={styles.grid}>
            <div className={styles.field}>
              <label className={styles.label} htmlFor={baseId + '-contactName'}>
                Full Name<span className={styles.requiredMark}>*</span>
              </label>
              <input
                id={baseId + '-contactName'}
                type="text"
                autoComplete="name"
                className={styles.input + (mergedErrors.contactName ? ' ' + styles.inputError : '')}
                value={values.contactName}
                aria-invalid={Boolean(mergedErrors.contactName)}
                aria-describedby={mergedErrors.contactName ? baseId + '-contactName-err' : undefined}
                onChange={(e) => updateField('contactName', e.target.value)}
                required
              />
              {mergedErrors.contactName ? (
                <span id={baseId + '-contactName-err'} className={styles.fieldError}>
                  {mergedErrors.contactName}
                </span>
              ) : null}
            </div>

            <div className={styles.field}>
              <label className={styles.label} htmlFor={baseId + '-contactEmail'}>
                Email Address<span className={styles.requiredMark}>*</span>
              </label>
              <input
                id={baseId + '-contactEmail'}
                type="email"
                autoComplete="email"
                className={styles.input + (mergedErrors.contactEmail ? ' ' + styles.inputError : '')}
                value={values.contactEmail}
                aria-invalid={Boolean(mergedErrors.contactEmail)}
                aria-describedby={mergedErrors.contactEmail ? baseId + '-contactEmail-err' : undefined}
                onChange={(e) => updateField('contactEmail', e.target.value)}
                required
              />
              {mergedErrors.contactEmail ? (
                <span id={baseId + '-contactEmail-err'} className={styles.fieldError}>
                  {mergedErrors.contactEmail}
                </span>
              ) : null}
            </div>

            <div className={styles.field}>
              <label className={styles.label} htmlFor={baseId + '-contactPhone'}>
                Phone Number (Optional)
              </label>
              <input
                id={baseId + '-contactPhone'}
                type="tel"
                autoComplete="tel"
                className={styles.input}
                value={values.contactPhone}
                onChange={(e) => updateField('contactPhone', e.target.value)}
              />
            </div>
          </div>
        </fieldset>

        <div className={styles.checkboxGroup}>
          <label className={styles.checkboxLabel} htmlFor={baseId + '-termsAccepted'}>
            <input
              id={baseId + '-termsAccepted'}
              type="checkbox"
              className={styles.checkbox}
              checked={values.termsAccepted}
              aria-invalid={Boolean(mergedErrors.termsAccepted)}
              aria-describedby={mergedErrors.termsAccepted ? baseId + '-terms-err' : undefined}
              onChange={(e) => updateField('termsAccepted', e.target.checked)}
            />
            <span>
              I understand that submitting this inquiry does not reserve a date, and I agree to
              the EventHall inquiry privacy and communication terms.
              <span className={styles.requiredMark}>*</span>
            </span>
          </label>
          {mergedErrors.termsAccepted ? (
            <span id={baseId + '-terms-err'} className={styles.fieldError}>
              {mergedErrors.termsAccepted}
            </span>
          ) : null}

          <label className={styles.checkboxLabel} htmlFor={baseId + '-marketingConsent'}>
            <input
              id={baseId + '-marketingConsent'}
              type="checkbox"
              className={styles.checkbox}
              checked={values.marketingConsent}
              onChange={(e) => updateField('marketingConsent', e.target.checked)}
            />
            <span>
              Optional: Send me seasonal venue updates and event announcements. (Leave unchecked
              for inquiry-only updates.)
            </span>
          </label>
        </div>

        <div className={styles.actions}>
          <button type="submit" className={styles.submitButton} disabled={isSubmitting}>
            {isSubmitting ? 'Submitting inquiry...' : 'Submit Inquiry'}
          </button>
          <Link href="/spaces" className={styles.secondaryButton}>
            Back to Spaces
          </Link>
        </div>
      </form>
    </main>
  );
}
