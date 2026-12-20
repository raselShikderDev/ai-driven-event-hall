import axios from 'axios';

// Relative URLs are routed by Next.js to the private API origin. This avoids browser CORS
// configuration and keeps the API origin out of client bundles in the default local setup.
export const apiClient = axios.create({
  baseURL: process.env.NEXT_PUBLIC_API_BASE_URL || '',
  timeout: 10000,
  headers: { Accept: 'application/json' }
});
