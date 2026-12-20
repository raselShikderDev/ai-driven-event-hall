import React from 'react';
import { StaffManagementView } from '@/modules/owner-staff/StaffManagementView';

export const metadata = {
  title: 'Owner Staff Provisioning | EventHall',
  description: 'Super Admin console to manage venue managers, coordinators, and finance staff.'
};

export default function OwnerStaffPage() {
  return <StaffManagementView />;
}
