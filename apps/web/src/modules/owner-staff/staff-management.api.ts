import axios from 'axios';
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
