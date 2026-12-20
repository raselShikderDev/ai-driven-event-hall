import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';
import type { CalendarEvent, CalendarQuery, Space } from '@eventhall/shared-types';
import { calendarRequestError, loadActiveSpaces, loadCalendar } from './calendar.api';

export interface StaffCalendarState {
  events: CalendarEvent[];
  spaces: Space[];
  turnaroundMinutes: number | null;
  loading: boolean;
  spacesLoading: boolean;
  error: string | null;
  spaceError: string | null;
  lastQuery: CalendarQuery | null;
}

export const initialCalendarState: StaffCalendarState = {
  events: [], spaces: [], turnaroundMinutes: null,
  loading: false, spacesLoading: false, error: null, spaceError: null, lastQuery: null
};

export const fetchStaffCalendar = createAsyncThunk(
  'staffCalendar/fetch',
  async (query: CalendarQuery, { rejectWithValue }) => {
    try { return await loadCalendar(query); }
    catch (error) { return rejectWithValue(calendarRequestError(error)); }
  }
);

export const fetchCalendarSpaces = createAsyncThunk(
  'staffCalendar/spaces',
  async (_, { rejectWithValue }) => {
    try { return await loadActiveSpaces(); }
    catch (error) { return rejectWithValue(calendarRequestError(error)); }
  }
);

const slice = createSlice({
  name: 'staffCalendar',
  initialState: initialCalendarState,
  reducers: {},
  extraReducers: (builder) => {
    builder
      .addCase(fetchStaffCalendar.pending, (state, action) => {
        state.loading = true;
        state.error = null;
        state.lastQuery = action.meta.arg;
      })
      .addCase(fetchStaffCalendar.fulfilled, (state, action) => {
        state.loading = false;
        state.events = action.payload.events;
        state.turnaroundMinutes = action.payload.turnaroundMinutes;
      })
      .addCase(fetchStaffCalendar.rejected, (state, action) => {
        state.loading = false;
        // Keep the previous successful view, but label it stale in the UI.
        state.error = typeof action.payload === 'string' ? action.payload : 'Unable to load the calendar.';
      })
      .addCase(fetchCalendarSpaces.pending, (state) => { state.spacesLoading = true; state.spaceError = null; })
      .addCase(fetchCalendarSpaces.fulfilled, (state, action) => {
        state.spacesLoading = false;
        state.spaces = action.payload;
      })
      .addCase(fetchCalendarSpaces.rejected, (state) => {
        state.spacesLoading = false;
        state.spaceError = 'Space filters are unavailable. You can still load all spaces.';
      });
  }
});

export const staffCalendarReducer = slice.reducer;
