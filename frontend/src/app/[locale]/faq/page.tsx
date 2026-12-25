import { getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import FAQClient from './FAQClient';
import { faqData } from './faqData';
import SeoExtras from '@/components/SeoExtras';
import { withSeoOverride } from '@/lib/seoOverrides';

async function baseMetadata({
  params: { locale },
}: {
  params: { locale: string };
}): Promise<Metadata> {
  const t = await getTranslations({ locale, namespace: 'seo' });
  const baseUrl = 'https://flughafen-muenchen.taxi';
  const path = '/faq';

  return {
    title: t('faq_title'),
    description: t('faq_description'),
    alternates: {
      canonical: locale === 'de' ? `${baseUrl}${path}` : `${baseUrl}/${locale}${path}`,
      languages: {
        'de': `${baseUrl}${path}`,
        'en': `${baseUrl}/en${path}`,
        'tr': `${baseUrl}/tr${path}`,
        'x-default': `${baseUrl}${path}`,
      },
    },
  };
}

// Title and description can be changed in the admin (SEO → Sayfalar)
export async function generateMetadata(props: { params: { locale: string } }): Promise<Metadata> {
  return withSeoOverride(await baseMetadata(props), props.params.locale, '/faq');
}

export default function FAQPage({
  params: { locale },
}: {
  params: { locale: string };
}) {
  const data = faqData[locale] || faqData.de;

  // Build FAQPage JSON-LD schema from all categories
  const faqSchema = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: data.categories.flatMap((cat) =>
      cat.items.map((item) => ({
        '@type': 'Question',
        name: item.question,
        acceptedAnswer: {
          '@type': 'Answer',
          text: item.answer,
        },
      }))
    ),
  };

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqSchema) }}
      />
      <FAQClient />
      <SeoExtras locale={locale} path="/faq" />
    </>
  );
}
