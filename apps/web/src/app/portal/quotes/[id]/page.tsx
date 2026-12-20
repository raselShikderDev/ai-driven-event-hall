import type { Metadata } from 'next';
import { QuoteReview } from '@/modules/portal-quotes/QuoteReview';

export const metadata: Metadata = { title: 'Review quote | EventHall', robots: { index: false, follow: false } };

export default function PortalQuotePage({ params }: { params: { id: string } }) {
  return <QuoteReview quoteId={params.id} />;
}
