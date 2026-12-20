'use client';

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
                    <span className={`${styles.roleBadge} ${getRoleBadgeClass(member.role)}`}>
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
