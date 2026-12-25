import { notFound } from 'next/navigation';
import { locales } from '@/i18n';
import { missingPage } from '@/lib/missingPage';

// Every address with more than one part that no other page answers.
export const dynamic = 'force-dynamic';

export default async function MissingPage({ params }: { params: { locale: string; rest: string[] } }) {
  if (!(locales as readonly string[]).includes(params.locale)) notFound();
  return missingPage(params.locale, `/${params.rest.join('/')}`);
}
