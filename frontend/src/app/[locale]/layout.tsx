import type { Metadata } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages, getTranslations } from 'next-intl/server';
import { Inter } from 'next/font/google';
import { headers } from 'next/headers';
import SiteChrome from '@/components/SiteChrome';
import '../globals.css';

const inter = Inter({ subsets: ['latin'] });

export async function generateMetadata({
  params: { locale },
}: {
  params: { locale: string };
}): Promise<Metadata> {
  const t = await getTranslations({ locale, namespace: 'seo' });
  const host = headers().get('host') ?? 'flughafen-muenchen.taxi';
  const baseUrl = `https://${host}`;
  const localePrefix = locale === 'de' ? '' : `/${locale}`;

  return {
    metadataBase: new URL(baseUrl),
    title: {
      default: t('home_title'),
      template: '%s | Munich Airport Taxi',
    },
    description: t('home_description'),
    keywords: 'Munich Airport Taxi, Flughafen München Taxi, Airport Transfer Munich, Flughafentransfer München',
    authors: [{ name: 'Osman Nar & M.Ali Nar' }],
    openGraph: {
      title: t('home_title'),
      description: t('home_description'),
      url: `${baseUrl}${localePrefix}`,
      siteName: 'Munich Airport Taxi',
      type: 'website',
      locale: locale === 'de' ? 'de_DE' : locale === 'en' ? 'en_US' : 'tr_TR',
      images: [
        {
          url: `/images/share-${locale}.jpg`,
          width: 1200,
          height: 630,
          alt: 'Munich Airport Taxi – Flughafentransfer München',
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: t('home_title'),
      description: t('home_description'),
      images: [`/images/share-${locale}.jpg`],
    },
    robots: {
      index: true,
      follow: true,
    },
    alternates: {
      canonical: `${baseUrl}${localePrefix}`,
      languages: {
        'de': baseUrl,
        'en': `${baseUrl}/en`,
        'tr': `${baseUrl}/tr`,
        'x-default': baseUrl,
      },
    },
  };
}

export default async function LocaleLayout({
  children,
  params: { locale },
}: {
  children: React.ReactNode;
  params: { locale: string };
}) {
  const messages = await getMessages();
  const host = headers().get('host') ?? 'flughafen-muenchen.taxi';
  const baseUrl = `https://${host}`;

  return (
    <html lang={locale}>
      <head>
        {/* Google Ads Tag — loads with consent mode (GDPR compliant) */}
        <script async src={`https://www.googletagmanager.com/gtag/js?id=AW-829027982`} />
        <script
          dangerouslySetInnerHTML={{
            __html: `
              window.dataLayer = window.dataLayer || [];
              function gtag(){dataLayer.push(arguments);}
              gtag('consent', 'default', {
                ad_storage: 'denied',
                analytics_storage: 'denied',
                ad_user_data: 'denied',
                ad_personalization: 'denied',
                wait_for_update: 500
              });
              gtag('js', new Date());
              gtag('config', 'AW-829027982', { send_page_view: false });
            `,
          }}
        />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              '@context': 'https://schema.org',
              '@type': 'WebSite',
              '@id': `${baseUrl}/#website`,
              'name': 'Flughafen München TAXI',
              'alternateName': 'Munich Airport Taxi',
              'url': baseUrl,
              'publisher': { '@id': `${baseUrl}/#organization` },
            }),
          }}
        />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              '@context': 'https://schema.org',
              '@type': 'Organization',
              '@id': `${baseUrl}/#organization`,
              'name': 'Flughafen-München.TAXI',
              'alternateName': ['Flughafen München TAXI', 'Munich Airport Taxi'],
              'url': baseUrl,
              'logo': { '@type': 'ImageObject', 'url': `${baseUrl}/icon.png` },
              'image': `${baseUrl}/images/hero-airport.webp`,
              'description': 'Festpreis-Taxi und Flughafentransfer zum und vom Flughafen München (MUC), rund um die Uhr. Sitz in Freising.',
              'telephone': '+4915141620000',
              'email': 'info@flughafen-muenchen.taxi',
              'address': {
                '@type': 'PostalAddress',
                'streetAddress': 'Eisvogelweg 2',
                'addressLocality': 'Freising',
                'postalCode': '85356',
                'addressRegion': 'Bayern',
                'addressCountry': 'DE',
              },
              'contactPoint': [{
                '@type': 'ContactPoint',
                'telephone': '+4915141620000',
                'email': 'info@flughafen-muenchen.taxi',
                'contactType': 'customer service',
                'areaServed': ['DE', 'AT'],
                'availableLanguage': ['German', 'English', 'Turkish'],
                'hoursAvailable': { '@type': 'OpeningHoursSpecification', 'dayOfWeek': ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'], 'opens': '00:00', 'closes': '23:59' },
              }],
            }),
          }}
        />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              '@context': 'https://schema.org',
              '@type': 'TaxiService',
              'name': 'Munich Airport Taxi',
              'url': baseUrl,
              'telephone': '+4915141620000',
              'email': 'info@flughafen-muenchen.taxi',
              'address': {
                '@type': 'PostalAddress',
                'streetAddress': 'Eisvogelweg 2',
                'addressLocality': 'Freising',
                'postalCode': '85356',
                'addressCountry': 'DE',
              },
              'geo': {
                '@type': 'GeoCoordinates',
                'latitude': '48.4021',
                'longitude': '11.7473',
              },
              'openingHours': 'Mo-Su 00:00-24:00',
              'priceRange': '€€',
              '@id': `${baseUrl}/#taxiservice`,
              'parentOrganization': { '@id': `${baseUrl}/#organization` },
              'logo': `${baseUrl}/images/logo-wide.webp`,
              'image': `${baseUrl}/images/hero-airport.webp`,
              'areaServed': [
                { '@type': 'Airport', 'name': 'Flughafen München (MUC)', 'iataCode': 'MUC' },
                { '@type': 'City', 'name': 'München' },
                { '@type': 'City', 'name': 'Freising' },
                { '@type': 'City', 'name': 'Erding' },
                { '@type': 'State', 'name': 'Bayern' },
              ],
              'serviceType': 'Airport Transfer',
              'availableLanguage': ['de', 'en', 'tr'],
            }),
          }}
        />
      </head>
      <body className={`${inter.className} flex flex-col min-h-screen bg-gray-50`}>
        <NextIntlClientProvider messages={messages}>
          <SiteChrome locale={locale}>{children}</SiteChrome>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
