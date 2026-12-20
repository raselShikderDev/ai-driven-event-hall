#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const unknown = args.filter((arg) => arg !== '--dry-run' && arg !== '--force');
if (unknown.length > 0) {
  console.error('Unknown arguments: ' + unknown.join(', '));
  process.exit(2);
}

const root = fs.realpathSync(process.cwd());

function insideRoot(target) {
  const rel = path.relative(root, target);
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function resolveSafe(rel) {
  const parts = rel.split(/[\\/]+/);
  if (parts.some((p) => p === '' || p === '.' || p === '..')) {
    throw new Error('Invalid path traversal in: ' + rel);
  }
  const target = path.resolve(root, ...parts);
  if (!insideRoot(target)) throw new Error('Target escapes project root: ' + rel);
  return target;
}

const manifest = new Map([
  [
    'apps/web/src/modules/owner-staff/staff-management.api.ts',
    `import axios from 'axios';
import {
  type ProvisionStaffRequest,
  type ProvisionStaffResponse,
  type StaffListResponse,
  ProvisionStaffResponseSchema,
  StaffListResponseSchema
} from '@eventhall/shared-types';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';

export const staffApiClient = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json'
  }
});

export async function fetchStaffRosterApi(): Promise<StaffListResponse> {
  const res = await staffApiClient.get('/owner/staff');
  return StaffListResponseSchema.parse(res.data);
}

export async function provisionStaffMemberApi(
  payload: ProvisionStaffRequest
): Promise<ProvisionStaffResponse> {
  const res = await staffApiClient.post('/owner/staff', payload);
  return ProvisionStaffResponseSchema.parse(res.data);
}
`
  ],
  [
    'apps/web/src/modules/owner-staff/staff-management.slice.ts',
    `import { createSlice, createAsyncThunk, type PayloadAction } from '@reduxjs/toolkit';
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
`
  ],
  [
    'apps/web/src/modules/owner-staff/StaffManagement.module.css',
    `.container {
  max-width: 1100px;
  margin: 0 auto;
  padding: 2.5rem 1.5rem;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  color: #1e293b;
}

.header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 2rem;
  border-bottom: 1px solid #e2e8f0;
  padding-bottom: 1.25rem;
}

.title {
  font-size: 1.75rem;
  font-weight: 700;
  color: #0f172a;
  margin: 0 0 0.25rem 0;
}

.subtitle {
  color: #64748b;
  font-size: 0.95rem;
  margin: 0;
}

.btnPrimary {
  background-color: #4f46e5;
  color: #ffffff;
  border: none;
  border-radius: 6px;
  padding: 0.65rem 1.25rem;
  font-weight: 600;
  font-size: 0.9rem;
  cursor: pointer;
  transition: background-color 0.15s ease;
}

.btnPrimary:hover {
  background-color: #4338ca;
}

.btnPrimary:disabled {
  background-color: #94a3b8;
  cursor: not-allowed;
}

.alertSuccess {
  background-color: #f0fdf4;
  border: 1px solid #bbf7d0;
  color: #166534;
  padding: 1rem;
  border-radius: 6px;
  margin-bottom: 1.5rem;
  font-size: 0.9rem;
}

.alertError {
  background-color: #fef2f2;
  border: 1px solid #fecaca;
  color: #991b1b;
  padding: 1rem;
  border-radius: 6px;
  margin-bottom: 1.5rem;
  font-size: 0.9rem;
}

.tableCard {
  background: #ffffff;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  overflow: hidden;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.05);
}

.table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
  font-size: 0.9rem;
}

.table th {
  background-color: #f8fafc;
  padding: 0.85rem 1.25rem;
  font-weight: 600;
  color: #475569;
  border-bottom: 1px solid #e2e8f0;
}

.table td {
  padding: 1rem 1.25rem;
  border-bottom: 1px solid #f1f5f9;
  color: #334155;
}

.roleBadge {
  display: inline-block;
  padding: 0.25rem 0.6rem;
  border-radius: 9999px;
  font-size: 0.75rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.roleManager { background-color: #ede9fe; color: #6d28d9; }
.roleCoordinator { background-color: #e0f2fe; color: #0369a1; }
.roleFinance { background-color: #fef3c7; color: #b45309; }
.roleAdmin { background-color: #fee2e2; color: #b91c1c; }
.roleOps { background-color: #ecfdf5; color: #047857; }
.roleContent { background-color: #f3e8ff; color: #7e22ce; }

.modalOverlay {
  position: fixed;
  top: 0; left: 0; right: 0; bottom: 0;
  background-color: rgba(15, 23, 42, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 50;
  padding: 1rem;
}

.modalContent {
  background: #ffffff;
  border-radius: 10px;
  max-width: 520px;
  width: 100%;
  padding: 2rem;
  box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.1);
}

.modalHeader {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 1.5rem;
}

.modalTitle {
  font-size: 1.25rem;
  font-weight: 700;
  color: #0f172a;
  margin: 0;
}

.formGroup {
  margin-bottom: 1.15rem;
}

.label {
  display: block;
  font-size: 0.85rem;
  font-weight: 600;
  color: #334155;
  margin-bottom: 0.35rem;
}

.input, .select {
  width: 100%;
  box-sizing: border-box;
  padding: 0.65rem 0.85rem;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  font-size: 0.9rem;
  color: #0f172a;
  background-color: #ffffff;
}

.input:focus, .select:focus {
  outline: none;
  border-color: #6366f1;
  box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.15);
}

.modalActions {
  display: flex;
  justify-content: flex-end;
  gap: 0.75rem;
  margin-top: 1.75rem;
}

.btnSecondary {
  background: #f1f5f9;
  color: #475569;
  border: none;
  border-radius: 6px;
  padding: 0.65rem 1.15rem;
  font-weight: 600;
  cursor: pointer;
}
`
  ],
  [
    'apps/web/src/modules/owner-staff/StaffManagementView.tsx',
    `'use client';

import React, { useState, useEffect } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import type { AppDispatch, RootState } from '@/lib/store';
import type { StaffRole } from '@eventhall/shared-types';
import {
  fetchStaffMembers,
  provisionStaffMember,
  clearStaffMessages
} from './staff-management.slice';
import styles from './StaffManagement.module.css';

const ALLOWED_STAFF_ROLES: Array<{ value: StaffRole; label: string; desc: string }> = [
  { value: 'VENUE_MANAGER', label: 'Venue Manager', desc: 'Booking approvals, price overrides, blackout dates' },
  { value: 'COORDINATOR', label: 'Event Coordinator', desc: 'Lead follow-ups, tour scheduling, quote drafting' },
  { value: 'FINANCE', label: 'Finance Officer', desc: 'Payment reconciliations, ledger tracking, refunds' },
  { value: 'ADMIN', label: 'Technical Administrator', desc: 'Integrations and system configuration' },
  { value: 'OPERATIONS', label: 'Operations Specialist', desc: 'Setup/teardown checklists and room turnovers' },
  { value: 'CONTENT_EDITOR', label: 'Content Editor', desc: 'Space catalog, pricing packages, media showcases' }
];

export function StaffManagementView() {
  const dispatch = useDispatch<AppDispatch>();
  const { staffList, isLoading, isSubmitting, error, successMessage } = useSelector(
    (state: RootState) => state.staffManagement
  );

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [role, setRole] = useState<StaffRole>('COORDINATOR');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [temporaryPassword, setTemporaryPassword] = useState('');

  useEffect(() => {
    dispatch(fetchStaffMembers());
  }, [dispatch]);

  const handleOpenModal = () => {
    dispatch(clearStaffMessages());
    setEmail('');
    setFullName('');
    setRole('COORDINATOR');
    setPhoneNumber('');
    setTemporaryPassword('');
    setIsModalOpen(true);
  };

  const handleCloseModal = () => {
    setIsModalOpen(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (temporaryPassword.length < 12) {
      alert('Temporary password must be at least 12 characters.');
      return;
    }

    const result = await dispatch(
      provisionStaffMember({
        email: email.trim(),
        fullName: fullName.trim(),
        role,
        temporaryPassword,
        phoneNumber: phoneNumber.trim() || undefined
      })
    );

    if (provisionStaffMember.fulfilled.match(result)) {
      setIsModalOpen(false);
    }
  };

  const getRoleBadgeClass = (r: StaffRole) => {
    switch (r) {
      case 'VENUE_MANAGER': return styles.roleManager;
      case 'COORDINATOR': return styles.roleCoordinator;
      case 'FINANCE': return styles.roleFinance;
      case 'ADMIN': return styles.roleAdmin;
      case 'OPERATIONS': return styles.roleOps;
      case 'CONTENT_EDITOR': return styles.roleContent;
      default: return '';
    }
  };

  return (
    <div className={styles.container}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>Staff & Role Management</h1>
          <p className={styles.subtitle}>Super Admin Venue Owner Provisioning Cockpit</p>
        </div>
        <button className={styles.btnPrimary} onClick={handleOpenModal}>
          + Provision New Staff
        </button>
      </header>

      {successMessage && <div className={styles.alertSuccess}>✓ {successMessage}</div>}
      {error && <div className={styles.alertError}>⚠ {error}</div>}

      <div className={styles.tableCard}>
        {isLoading ? (
          <div style={{ padding: '2rem', textAlign: 'center', color: '#64748b' }}>
            Loading staff roster...
          </div>
        ) : staffList.length === 0 ? (
          <div style={{ padding: '3rem', textAlign: 'center', color: '#64748b' }}>
            No staff accounts provisioned yet. Use the button above to add managers, coordinators, or finance officers.
          </div>
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Full Name</th>
                <th>Email Address</th>
                <th>Role</th>
                <th>Phone</th>
                <th>Provisioned On</th>
              </tr>
            </thead>
            <tbody>
              {staffList.map((member) => (
                <tr key={member.id}>
                  <td style={{ fontWeight: 600 }}>{member.fullName}</td>
                  <td>{member.email}</td>
                  <td>
                    <span className={\`\${styles.roleBadge} \${getRoleBadgeClass(member.role)}\`}>
                      {member.role.replace('_', ' ')}
                    </span>
                  </td>
                  <td>{member.phoneNumber || '—'}</td>
                  <td>{new Date(member.createdAt).toLocaleDateString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {isModalOpen && (
        <div className={styles.modalOverlay}>
          <div className={styles.modalContent}>
            <div className={styles.modalHeader}>
              <h2 className={styles.modalTitle}>Provision Staff Account</h2>
              <button
                onClick={handleCloseModal}
                style={{ background: 'none', border: 'none', fontSize: '1.25rem', cursor: 'pointer' }}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSubmit}>
              <div className={styles.formGroup}>
                <label className={styles.label}>Full Name *</label>
                <input
                  className={styles.input}
                  type="text"
                  required
                  placeholder="e.g. Jane Doe"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                />
              </div>

              <div className={styles.formGroup}>
                <label className={styles.label}>Staff Email *</label>
                <input
                  className={styles.input}
                  type="email"
                  required
                  placeholder="jane@eventhall.local"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>

              <div className={styles.formGroup}>
                <label className={styles.label}>Staff Role *</label>
                <select
                  className={styles.select}
                  value={role}
                  onChange={(e) => setRole(e.target.value as StaffRole)}
                >
                  {ALLOWED_STAFF_ROLES.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label} — {opt.desc}
                    </option>
                  ))}
                </select>
              </div>

              <div className={styles.formGroup}>
                <label className={styles.label}>Phone Number (Optional)</label>
                <input
                  className={styles.input}
                  type="tel"
                  placeholder="+1 555-0192"
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                />
              </div>

              <div className={styles.formGroup}>
                <label className={styles.label}>Temporary Password (min 12 chars) *</label>
                <input
                  className={styles.input}
                  type="password"
                  required
                  minLength={12}
                  placeholder="At least 12 characters"
                  value={temporaryPassword}
                  onChange={(e) => setTemporaryPassword(e.target.value)}
                />
              </div>

              <div className={styles.modalActions}>
                <button type="button" className={styles.btnSecondary} onClick={handleCloseModal}>
                  Cancel
                </button>
                <button type="submit" className={styles.btnPrimary} disabled={isSubmitting}>
                  {isSubmitting ? 'Creating...' : 'Provision Staff'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
`
  ],
  [
    'apps/web/src/app/operations/owner/staff/page.tsx',
    `import React from 'react';
import { StaffManagementView } from '@/modules/owner-staff/StaffManagementView';

export const metadata = {
  title: 'Owner Staff Provisioning | EventHall',
  description: 'Super Admin console to manage venue managers, coordinators, and finance staff.'
};

export default function OwnerStaffPage() {
  return <StaffManagementView />;
}
`
  ],
  [
    'apps/web/test/staff-management.test.ts',
    `import assert from 'node:assert/strict';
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
`
  ]
]);

function patchStore(text) {
  if (text.includes('staffManagementReducer')) return text;
  let next = text;
  if (!next.includes("from '@/modules/owner-staff/staff-management.slice'")) {
    next = "import { staffManagementReducer } from '@/modules/owner-staff/staff-management.slice';\n" + next;
  }
  next = next.replace(
    /reducer:\s*\{/,
    'reducer: {\n    staffManagement: staffManagementReducer,'
  );
  return next;
}

function patchPackage(text) {
  const pkg = JSON.parse(text);
  if (!pkg.scripts?.test.includes('test/staff-management.test.ts')) {
    pkg.scripts.test += ' test/staff-management.test.ts';
  }
  return JSON.stringify(pkg, null, 2) + '\n';
}

function backupName(target) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let candidate = target + '.bak-' + stamp;
  let n = 1;
  while (fs.existsSync(candidate)) candidate = target + '.bak-' + stamp + '-' + n++;
  return candidate;
}

function main() {
  const created = [...manifest.keys()].map((r) => [r, resolveSafe(r)]);
  const patches = [
    ['apps/web/src/lib/store/index.ts', resolveSafe('apps/web/src/lib/store/index.ts'), patchStore],
    ['apps/web/package.json', resolveSafe('apps/web/package.json'), patchPackage]
  ];

  console.log('EventHall Batch 22 targets:');
  for (const [r, t] of created) console.log('  ' + r + ' — ' + (fs.existsSync(t) ? 'exists' : 'new'));
  for (const [r] of patches) console.log('  ' + r + ' — patch existing');

  const existing = created.filter(([, t]) => fs.existsSync(t));
  if ((existing.length > 0 || patches.length > 0) && !force) {
    console.error('This batch creates/patches existing files. Re-run with --force.');
    process.exitCode = 1;
    return;
  }

  const backups = [
    ...existing.map(([r, t]) => [r, t, backupName(t)]),
    ...patches.map(([r, t]) => [r, t, backupName(t)])
  ];

  if (dryRun) {
    console.log('[DRY RUN] Backups that --force would create:');
    for (const [r, , b] of backups) console.log('  ' + r + ' -> ' + path.relative(root, b));
    console.log('[DRY RUN] No files written.');
    return;
  }

  for (const [r, t, b] of backups) {
    fs.copyFileSync(t, b, fs.constants.COPYFILE_EXCL);
    console.log('Backup: ' + r + ' -> ' + path.relative(root, b));
  }

  for (const [r, t] of created) {
    fs.mkdirSync(path.dirname(t), { recursive: true });
    fs.writeFileSync(t, manifest.get(r), 'utf8');
    console.log('Wrote: ' + r);
  }

  for (const [r, t, patch] of patches) {
    const current = fs.readFileSync(t, 'utf8');
    fs.writeFileSync(t, patch(current), 'utf8');
    console.log('Patched: ' + r);
  }

  console.log('Batch 22 written successfully.');
}

try {
  main();
} catch (err) {
  console.error(err.message || err);
  process.exitCode = 1;
}