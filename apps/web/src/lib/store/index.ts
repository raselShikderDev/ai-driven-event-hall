import { portalQuoteReducer } from '@/modules/portal-quotes/portal-quotes.slice';
import { staffCalendarReducer } from '@/modules/calendar/calendar.slice';
import { staffManagementReducer } from '@/modules/owner-staff/staff-management.slice';
import { configureStore } from '@reduxjs/toolkit';
import { spacesReducer } from '@/features/spaces/spaces.slice';
import { inquiryReducer } from '../../modules/inquiry';

export function makeStore() {
  return configureStore({ reducer: {
    portalQuote: portalQuoteReducer,
    staffCalendar: staffCalendarReducer,
    staffManagement: staffManagementReducer,
    inquiry: inquiryReducer, spaces: spacesReducer } });
}

export type AppStore = ReturnType<typeof makeStore>;
export type RootState = ReturnType<AppStore['getState']>;
export type AppDispatch = AppStore['dispatch'];
