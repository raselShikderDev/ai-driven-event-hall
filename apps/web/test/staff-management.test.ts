import assert from 'node:assert/strict';
import test from 'node:test';
import {
  staffManagementReducer,
  initialStaffManagementState,
  clearStaffMessages,
  fetchStaffMembers,
  provisionStaffMember
} from '../src/modules/owner-staff/staff-management.slice';
import type { StaffSummary } from '@eventhall/shared-types';

const mockStaff: StaffSummary = {
  id: '99999999-9999-4999-8999-999999999999',
  email: 'coordinator@eventhall.local',
  fullName: 'Sarah Coordinator',
  role: 'COORDINATOR',
  phoneNumber: '+15551234567',
  createdAt: new Date().toISOString()
};

test('staffManagementReducer handles clearStaffMessages', () => {
  const dirty = {
    ...initialStaffManagementState,
    error: 'Some error',
    successMessage: 'Some success'
  };
  const next = staffManagementReducer(dirty, clearStaffMessages());
  assert.equal(next.error, null);
  assert.equal(next.successMessage, null);
});

test('staffManagementReducer handles fetchStaffMembers.fulfilled', () => {
  const action = {
    type: fetchStaffMembers.fulfilled.type,
    payload: [mockStaff]
  };
  const next = staffManagementReducer(initialStaffManagementState, action);
  assert.equal(next.isLoading, false);
  assert.equal(next.staffList.length, 1);
  assert.equal(next.staffList[0]?.role, 'COORDINATOR');
});

test('staffManagementReducer handles provisionStaffMember.fulfilled', () => {
  const newStaff: StaffSummary = {
    id: '88888888-8888-4888-8888-888888888888',
    email: 'finance@eventhall.local',
    fullName: 'Frank Finance',
    role: 'FINANCE',
    createdAt: new Date().toISOString()
  };
  const action = {
    type: provisionStaffMember.fulfilled.type,
    payload: {
      message: 'Staff account provisioned successfully.',
      staff: newStaff
    }
  };
  const next = staffManagementReducer(initialStaffManagementState, action);
  assert.equal(next.isSubmitting, false);
  assert.equal(next.staffList.length, 1);
  assert.equal(next.staffList[0]?.email, 'finance@eventhall.local');
  assert.equal(next.successMessage, 'Staff account provisioned successfully.');
});

test('staffManagementReducer handles provisionStaffMember.rejected', () => {
  const action = {
    type: provisionStaffMember.rejected.type,
    payload: 'A user with this email address already exists.'
  };
  const next = staffManagementReducer(initialStaffManagementState, action);
  assert.equal(next.isSubmitting, false);
  assert.equal(next.error, 'A user with this email address already exists.');
});
