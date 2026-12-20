import { createAsyncThunk, createSlice, type PayloadAction } from '@reduxjs/toolkit';
import {
  fetchInquirySpaces,
  submitInquiryRequest,
  toInquiryApiError,
  type InquiryApiError,
  type InquiryHttpClient
} from './inquiry.api';
import {
  type InquiryApiPayload,
  type InquirySpaceOption,
  type InquirySubmissionResult
} from './inquiry.schema';

export interface InquiryState {
  spaces: InquirySpaceOption[];
  spacesStatus: 'idle' | 'loading' | 'succeeded' | 'failed';
  spacesError: string | null;
  submitStatus: 'idle' | 'submitting' | 'succeeded' | 'failed';
  activeIdempotencyKey: string | null;
  lastFingerprint: string | null;
  submissionResult: InquirySubmissionResult | null;
  error: InquiryApiError | null;
}

export const initialInquiryState: InquiryState = {
  spaces: [],
  spacesStatus: 'idle',
  spacesError: null,
  submitStatus: 'idle',
  activeIdempotencyKey: null,
  lastFingerprint: null,
  submissionResult: null,
  error: null
};

export function createIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return 'eh-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}

export function resolveIdempotencyKeyForAttempt(
  state: Pick<InquiryState, 'activeIdempotencyKey' | 'lastFingerprint'>,
  fingerprint: string,
  keyFactory: () => string = createIdempotencyKey
): { idempotencyKey: string; fingerprint: string } {
  if (state.activeIdempotencyKey && state.lastFingerprint === fingerprint) {
    return { idempotencyKey: state.activeIdempotencyKey, fingerprint };
  }
  return { idempotencyKey: keyFactory(), fingerprint };
}

export const loadInquirySpaces = createAsyncThunk<
  InquirySpaceOption[],
  { client?: InquiryHttpClient } | void,
  { rejectValue: string }
>('inquiry/loadSpaces', async (arg, { rejectWithValue }) => {
  try {
    return await fetchInquirySpaces(arg?.client);
  } catch (err) {
    return rejectWithValue(toInquiryApiError(err).message);
  }
});

export const submitInquiry = createAsyncThunk<
  InquirySubmissionResult,
  {
    payload: InquiryApiPayload;
    idempotencyKey: string;
    fingerprint: string;
    client?: InquiryHttpClient;
  },
  { rejectValue: InquiryApiError }
>('inquiry/submit', async (arg, { rejectWithValue }) => {
  try {
    return await submitInquiryRequest(arg.payload, arg.idempotencyKey, arg.client);
  } catch (err) {
    return rejectWithValue(toInquiryApiError(err));
  }
});

const inquirySlice = createSlice({
  name: 'inquiry',
  initialState: initialInquiryState,
  reducers: {
    prepareSubmissionAttempt(
      state,
      action: PayloadAction<{ idempotencyKey: string; fingerprint: string }>
    ) {
      state.activeIdempotencyKey = action.payload.idempotencyKey;
      state.lastFingerprint = action.payload.fingerprint;
      state.error = null;
    },
    clearInquiryError(state) {
      state.error = null;
      if (state.submitStatus === 'failed') {
        state.submitStatus = 'idle';
      }
    },
    resetInquiryFlow(state) {
      state.submitStatus = 'idle';
      state.activeIdempotencyKey = null;
      state.lastFingerprint = null;
      state.submissionResult = null;
      state.error = null;
    }
  },
  extraReducers: (builder) => {
    builder
      .addCase(loadInquirySpaces.pending, (state) => {
        state.spacesStatus = 'loading';
        state.spacesError = null;
      })
      .addCase(loadInquirySpaces.fulfilled, (state, action) => {
        state.spacesStatus = 'succeeded';
        state.spaces = action.payload;
      })
      .addCase(loadInquirySpaces.rejected, (state, action) => {
        state.spacesStatus = 'failed';
        state.spacesError = action.payload || 'Unable to load venue spaces.';
      })
      .addCase(submitInquiry.pending, (state, action) => {
        state.submitStatus = 'submitting';
        state.activeIdempotencyKey = action.meta.arg.idempotencyKey;
        state.lastFingerprint = action.meta.arg.fingerprint;
        state.error = null;
      })
      .addCase(submitInquiry.fulfilled, (state, action) => {
        state.submitStatus = 'succeeded';
        state.submissionResult = action.payload;
        state.activeIdempotencyKey = null;
        state.lastFingerprint = null;
        state.error = null;
      })
      .addCase(submitInquiry.rejected, (state, action) => {
        state.submitStatus = 'failed';
        state.error = action.payload || {
          status: null,
          code: 'SUBMIT_FAILED',
          message: 'Unable to submit your inquiry right now.',
          retryable: true
        };
      });
  }
});

export const { prepareSubmissionAttempt, clearInquiryError, resetInquiryFlow } =
  inquirySlice.actions;
export const inquiryReducer = inquirySlice.reducer;
