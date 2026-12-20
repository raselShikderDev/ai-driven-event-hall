import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';
import type { QuoteResponse } from '@eventhall/shared-types';
import { fetchCustomerQuote, quoteRequestError } from './portal-quotes.api';

export interface PortalQuoteState {
  quote: QuoteResponse | null;
  requestedId: string | null;
  requestId: string | null;
  loading: boolean;
  error: string | null;
}

export const initialPortalQuoteState: PortalQuoteState = {
  quote: null,
  requestedId: null,
  requestId: null,
  loading: false,
  error: null
};

export const loadPortalQuote = createAsyncThunk<QuoteResponse, string, { rejectValue: string }>(
  'portalQuote/load',
  async (quoteId, { rejectWithValue }) => {
    try { return await fetchCustomerQuote(quoteId); }
    catch (error) { return rejectWithValue(quoteRequestError(error)); }
  }
);

const slice = createSlice({
  name: 'portalQuote',
  initialState: initialPortalQuoteState,
  reducers: {},
  extraReducers: (builder) => {
    builder
      .addCase(loadPortalQuote.pending, (state, action) => {
        state.quote = null;
        state.loading = true;
        state.error = null;
        state.requestedId = action.meta.arg;
        state.requestId = action.meta.requestId;
      })
      .addCase(loadPortalQuote.fulfilled, (state, action) => {
        if (state.requestId !== action.meta.requestId || state.requestedId !== action.meta.arg) return;
        state.loading = false;
        state.requestId = null;
        state.quote = action.payload;
      })
      .addCase(loadPortalQuote.rejected, (state, action) => {
        if (state.requestId !== action.meta.requestId || state.requestedId !== action.meta.arg) return;
        state.loading = false;
        state.requestId = null;
        state.error = action.payload || 'Quote could not be loaded. Try again.';
      });
  }
});

export const portalQuoteReducer = slice.reducer;
