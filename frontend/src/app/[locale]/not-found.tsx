import Link from 'next/link';
import { useLocale } from 'next-intl';
import { ArrowRight, Phone } from 'lucide-react';
import { CONTACT_INFO } from '@/lib/utils';

const T = {
  de: { title: 'Diese Seite gibt es nicht', text: 'Vielleicht ist der Link alt oder die Adresse hat einen Tippfehler. Ihren Preis zum Flughafen München sehen Sie hier sofort:', cta: 'Preis berechnen', more: 'Oder direkt zu:', links: [['Alle Orte und Preise', '/blog/taxi-flughafen-muenchen'], ['Treffpunkt am Flughafen', '/treffpunkt-flughafen-muenchen'], ['Fahrzeuge', '/vehicles'], ['Häufige Fragen', '/faq'], ['Kontakt', '/contact']] },
  en: { title: 'This page does not exist', text: 'The link may be old, or there is a typo in the address. See your price to Munich Airport right here:', cta: 'Get your price', more: 'Or go straight to:', links: [['Airport to city centre', '/munich-airport-to-city-centre'], ['Meeting point at the airport', '/treffpunkt-flughafen-muenchen'], ['Vehicles', '/vehicles'], ['FAQ', '/faq'], ['Contact', '/contact']] },
  tr: { title: 'Bu sayfa yok', text: 'Link eski olabilir veya adreste yazım hatası vardır. Münih Havalimanı fiyatınızı buradan hemen görebilirsiniz:', cta: 'Fiyatı hesapla', more: 'Veya doğrudan:', links: [['Havalimanı → şehir merkezi', '/munich-airport-to-city-centre'], ['Havalimanında buluşma noktası', '/treffpunkt-flughafen-muenchen'], ['Araçlar', '/vehicles'], ['Sık sorulan sorular', '/faq'], ['İletişim', '/contact']] },
} as const;

export default function NotFound() {
  const locale = useLocale() as keyof typeof T;
  const t = T[locale] || T.de;
  const prefix = locale === 'de' ? '' : `/${locale}`;
  return (
    <div className="mx-auto max-w-3xl px-4 pb-20 pt-32 sm:px-6 lg:pt-40">
      <h1 className="text-3xl font-extrabold text-primary-700 sm:text-4xl">{t.title}</h1>
      <p className="mt-4 text-lg leading-relaxed text-gray-700">{t.text}</p>
      <div className="mt-7 flex flex-col gap-3 sm:flex-row">
        <Link href={`${prefix}/#booking`} className="inline-flex items-center justify-center gap-2 rounded-xl bg-gold-400 px-7 py-3.5 font-bold text-primary-900 transition-colors hover:bg-gold-300">{t.cta} <ArrowRight size={18} aria-hidden /></Link>
        <a href={CONTACT_INFO.phoneHref} className="inline-flex items-center justify-center gap-2 rounded-xl border border-gray-300 bg-white px-7 py-3.5 font-bold text-primary-700 transition-colors hover:bg-gray-50"><Phone size={18} aria-hidden /> {CONTACT_INFO.phone}</a>
      </div>
      <p className="mt-10 text-sm font-bold text-primary-700">{t.more}</p>
      <ul className="mt-3 flex flex-wrap gap-2">
        {t.links.map(([label, href]) => <li key={href}><Link href={`${prefix}${href}`} className="inline-flex min-h-[40px] items-center rounded-full border border-gray-300 bg-white px-4 text-sm text-gray-800 transition-colors hover:border-gold-400 hover:text-primary-700">{label}</Link></li>)}
      </ul>
    </div>
  );
}
