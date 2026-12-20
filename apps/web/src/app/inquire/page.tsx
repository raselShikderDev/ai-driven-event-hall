import React from 'react';
import { InquiryForm } from '../../modules/inquiry';

type SearchParamsRecord = Record<string, string | string[] | undefined>;

interface InquirePageProps {
  searchParams?: SearchParamsRecord | Promise<SearchParamsRecord>;
}

function firstParam(value: string | string[] | undefined): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return '';
}

export default async function InquirePage({ searchParams }: InquirePageProps) {
  const resolved = searchParams ? await Promise.resolve(searchParams) : {};
  return (
    <InquiryForm
      initialSpaceSlug={firstParam(resolved.space)}
      initialStart={firstParam(resolved.start)}
      initialEnd={firstParam(resolved.end)}
    />
  );
}
