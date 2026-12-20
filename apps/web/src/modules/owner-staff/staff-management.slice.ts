import { createSlice, createAsyncThunk, type PayloadAction } from '@reduxjs/toolkit';
import type { StaffSummary, ProvisionStaffRequest } from '@eventhall/shared-types';
import { fetchStaffRosterApi, provisionStaffMemberApi } from './staff-management.api';

export interface StaffManagementState {
  staffList: StaffSummary[];
  isLoading: boolean;
  isSubmitting: boolean;
  error: string | null;
  successMessage: string | null;
}

export const initialStaffManagementState: StaffManagementState = {
  staffList: [],
  isLoading: false,
  isSubmitting: false,
  error: null,
  successMessage: null
};

export const fetchStaffMembers = createAsyncThunk(
  'staffManagement/fetchMembers',
  async (_, { rejectWithValue }) => {
    try {
      const data = await fetchStaffRosterApi();
      return data.staff;
    } catch (err: any) {
      const msg = err.response?.data?.error?.message || err.message || 'Failed to fetch staff accounts';
      return rejectWithValue(msg);
    }
  }
);

export const provisionStaffMember = createAsyncThunk(
  'staffManagement/provisionMember',
  async (payload: ProvisionStaffRequest, { rejectWithValue }) => {
    try {
      const data = await provisionStaffMemberApi(payload);
      return data;
    } catch (err: any) {
      const msg = err.response?.data?.error?.message || err.message || 'Failed to provision staff member';
      return rejectWithValue(msg);
    }
  }
);

export const staffManagementSlice = createSlice({
  name: 'staffManagement',
  initialState: initialStaffManagementState,
  reducers: {
    clearStaffMessages(state) {
      state.error = null;
      state.successMessage = null;
    }
  },
  extraReducers: (builder) => {
    builder
      // Fetch Staff
      .addCase(fetchStaffMembers.pending, (state) => {
        state.isLoading = true;
        state.error = null;
      })
      .addCase(fetchStaffMembers.fulfilled, (state, action: PayloadAction<StaffSummary[]>) => {
        state.isLoading = false;
        state.staffList = action.payload;
      })
      .addCase(fetchStaffMembers.rejected, (state, action) => {
        state.isLoading = false;
        state.error = (action.payload as string) || 'Could not load staff accounts';
      })
      // Provision Staff
      .addCase(provisionStaffMember.pending, (state) => {
        state.isSubmitting = true;
        state.error = null;
        state.successMessage = null;
      })
      .addCase(provisionStaffMember.fulfilled, (state, action) => {
        state.isSubmitting = false;
        state.staffList.unshift(action.payload.staff);
        state.successMessage = action.payload.message;
      })
      .addCase(provisionStaffMember.rejected, (state, action) => {
        state.isSubmitting = false;
        state.error = (action.payload as string) || 'Provisioning failed';
      });
  }
});

export const { clearStaffMessages } = staffManagementSlice.actions;
export const staffManagementReducer = staffManagementSlice.reducer;
