export { InquiryForm, type InquiryFormProps } from './InquiryForm';
export {
  inquiryReducer,
  initialInquiryState,
  loadInquirySpaces,
  submitInquiry,
  prepareSubmissionAttempt,
  clearInquiryError,
  resetInquiryFlow,
  resolveIdempotencyKeyForAttempt,
  type InquiryState
} from './inquiry.slice';
export {
  InquiryFormSchema,
  buildInquiryPayload,
  computePayloadFingerprint,
  normalizeInquiryResponse,
  type InquiryFormValues,
  type InquiryApiPayload,
  type InquirySpaceOption,
  type InquirySubmissionResult
} from './inquiry.schema';
