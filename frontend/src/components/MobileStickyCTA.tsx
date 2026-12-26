'use client';

import { Phone, Ban, BadgeEuro, MessageCircle } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useLocale } from 'next-intl';
import { CONTACT_INFO, buildWhatsAppLink } from '@/lib/utils';
import { LA_TOGGLE_EVENT, useLiveAssistState, useLiveAssistConfig, isPricePage, isBookingPage, readTripContext } from '@/lib/liveAssist';

const TEXTS: Record<string, { cancel: string; fixed: string; cta: string; call: string }> = {
  de: { cancel: 'Kostenloser Storno bis 3 Std.', fixed: 'Festpreis garantiert', cta: 'Preis berechnen', call: 'Anrufen' },
  en: { cancel: 'Free cancellation up to 3 hrs', fixed: 'Fixed price guaranteed', cta: 'Get price', call: 'Call' },
  tr: { cancel: '3 saate kadar ücretsiz iptal', fixed: 'Sabit fiyat garantili', cta: 'Fiyat hesapla', call: 'Ara' },
};

export default function MobileStickyCTA() {
  const pathname = usePathname();
  const locale = useLocale();
  const t = TEXTS[locale] || TEXTS.de;
  const liveAssist = useLiveAssistConfig();
  const chat = useLiveAssistState();
  const onFunnel = isPricePage(pathname || '') || isBookingPage(pathname || '');
  const isBookingFlow = pathname?.includes('/ergebnisse') || pathname?.includes('/buchen') || pathname?.includes('/booking');

  return (
    <div data-mobile-sticky className="fixed bottom-0 left-0 right-0 z-40 md:hidden">
      {/* Trust line */}
      <div className="bg-green-700 text-white text-center py-1 text-xs font-medium px-4 flex items-center justify-center gap-1.5">
        <Ban size={11} className="shrink-0" /> {t.cancel}
        <span className="mx-1">·</span>
        <BadgeEuro size={11} className="shrink-0" /> {t.fixed}
      </div>
      {/* CTA buttons — alle gleich breit in einer Reihe */}
      <div className="bg-white border-t border-gray-200 shadow-2xl px-3 py-3 flex gap-2 justify-center">
        {!isBookingFlow && (
          <a
            href="#booking"
            className="flex-1 basis-0 min-w-0 flex items-center justify-center bg-primary-600 hover:bg-primary-700 text-white text-center py-3.5 px-1 rounded-xl font-bold text-[13px] leading-none whitespace-nowrap transition-colors"
          >
            {t.cta}
          </a>
        )}
        <a
          href={CONTACT_INFO.phoneHref}
          className="flex-1 basis-0 min-w-0 flex items-center justify-center gap-1.5 bg-gold-400 hover:bg-gold-500 text-primary-600 py-3.5 px-1 rounded-xl font-bold text-[13px] leading-none whitespace-nowrap transition-colors"
        >
          <Phone size={16} className="shrink-0" />
          {t.call}
        </a>
        {/* Live-Assistent an: Chat statt WhatsApp, gleiche Größe (WhatsApp bleibt im Chat erreichbar, wenn niemand online ist) */}
        {liveAssist?.enabled ? (
          <button
            type="button"
            onClick={() => window.dispatchEvent(new Event(LA_TOGGLE_EVENT))}
            aria-expanded={chat.open}
            className="la-bar-chat relative flex-1 basis-0 min-w-0 flex items-center justify-center gap-1.5 bg-gradient-to-br from-green-600 to-green-700 text-white py-3.5 px-1 rounded-xl font-bold text-[13px] leading-none whitespace-nowrap"
          >
            <span className="la-bar-shine" aria-hidden />
            <span className="relative shrink-0">
              <MessageCircle size={16} />
              {chat.live && (
                <span className="absolute -top-1 -right-1 flex h-2 w-2" aria-hidden>
                  <span className="absolute inset-0 rounded-full bg-lime-300 animate-ping motion-reduce:hidden" />
                  <span className="relative h-2 w-2 rounded-full bg-lime-300" />
                </span>
              )}
            </span>
            Chat
            {chat.unread > 0 && <span className="bg-red-500 text-white text-[11px] rounded-full px-1.5 py-0.5">{chat.unread}</span>}
          </button>
        ) : (
        <a
          href={CONTACT_INFO.whatsapp}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => {
            // Wie beim schwebenden Button: Strecke/Preis erst beim Klick lesen.
            e.currentTarget.href = onFunnel && liveAssist?.wa_prefill_enabled
              ? buildWhatsAppLink(readTripContext(pathname || ''), locale)
              : CONTACT_INFO.whatsapp;
          }}
          className="flex-1 basis-0 min-w-0 flex items-center justify-center gap-1.5 bg-green-500 hover:bg-green-600 text-white py-3.5 px-1 rounded-xl font-bold text-[13px] leading-none whitespace-nowrap transition-colors"
          aria-label="WhatsApp Chat"
        >
          <svg className="w-4 h-4 shrink-0" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
          </svg>
          WhatsApp
        </a>
        )}
      </div>
    </div>
  );
}
