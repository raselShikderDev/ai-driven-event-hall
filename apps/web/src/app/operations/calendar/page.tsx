import type { Metadata } from 'next';
import { StaffCalendarView } from '@/modules/calendar/StaffCalendarView';

export const metadata: Metadata = { title: 'Staff calendar | EventHall' };

export default function OperationsCalendarPage() {
  return <StaffCalendarView />;
}
