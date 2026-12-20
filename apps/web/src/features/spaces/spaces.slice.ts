import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';
import axios from 'axios';
import { SpaceListResponseSchema, type Space } from '@eventhall/shared-types';
import { apiClient } from '@/lib/api/client';
import type { RootState } from '@/lib/store';

export type SpacesStatus = 'idle' | 'loading' | 'succeeded' | 'failed';
export interface SpacesState {
  items: Space[];
  status: SpacesStatus;
  error: string | null;
}

const initialState: SpacesState = { items: [], status: 'idle', error: null };

export const fetchSpaces = createAsyncThunk<Space[], void, { state: RootState; rejectValue: string }>(
  'spaces/fetchSpaces',
  async (_arg, { rejectWithValue }) => {
    try {
      const response = await apiClient.get<unknown>('/api/v1/spaces');
      const parsed = SpaceListResponseSchema.safeParse(response.data);
      if (!parsed.success) return rejectWithValue('The spaces response did not match the API contract.');
      return parsed.data.spaces;
    } catch (error: unknown) {
      if (axios.isAxiosError(error)) {
        const data = error.response?.data as { error?: { message?: unknown } } | undefined;
        const message = data?.error?.message;
        return rejectWithValue(typeof message === 'string' ? message : 'Could not load spaces. Check that the API is running, then retry.');
      }
      return rejectWithValue('Could not load spaces. Please retry.');
    }
  },
  { condition: (_arg, { getState }) => getState().spaces.status !== 'loading' }
);

export const spacesSlice = createSlice({
  name: 'spaces',
  initialState,
  reducers: {},
  extraReducers(builder) {
    builder
      .addCase(fetchSpaces.pending, (state) => {
        state.status = 'loading';
        state.error = null;
      })
      .addCase(fetchSpaces.fulfilled, (state, action) => {
        state.status = 'succeeded';
        state.items = action.payload;
        state.error = null;
      })
      .addCase(fetchSpaces.rejected, (state, action) => {
        state.status = 'failed';
        state.error = action.payload ?? 'Could not load spaces. Please retry.';
      });
  }
});

export const spacesReducer = spacesSlice.reducer;
