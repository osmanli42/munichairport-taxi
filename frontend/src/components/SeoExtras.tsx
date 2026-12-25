import Link from 'next/link';
import { seoEntry } from '@/lib/seoOverrides';

// Extra section and links added in the admin (SEO → Sayfalar → Sayfaya ekle). Renders nothing for
// pages without an entry, so the page looks exactly as before.
const TITLE: Record<string, string> = { de: 'Das passt dazu', en: 'Related pages', tr: 'İlgili sayfalar' };

export default async function SeoExtras({ locale, path }: { locale: string; path: string }) {
  const e = await seoEntry(locale, path);
  if (!e?.s && !e?.l?.length) return null;
  return (
    <section className="mx-auto w-full max-w-6xl px-4 py-10 sm:px-6">
      {e.s && (
        <div className="max-w-3xl">
          <h2 className="text-2xl font-extrabold text-primary-700">{e.s.h}</h2>
          {e.s.p.map((p, i) => <p key={i} className="mt-3 leading-relaxed text-gray-700">{p}</p>)}
        </div>
      )}
      {e.l && e.l.length > 0 && (
        <nav aria-label={TITLE[locale] || TITLE.de} className={e.s ? 'mt-8' : ''}>
          <p className="text-sm font-bold text-primary-700">{TITLE[locale] || TITLE.de}</p>
          <ul className="mt-3 flex flex-wrap gap-2">
            {e.l.map(([to, label]) => (
              <li key={to}><Link href={to} className="inline-flex min-h-[40px] items-center rounded-full border border-gray-300 bg-white px-4 text-sm text-gray-800 transition-colors hover:border-gold-400 hover:text-primary-700">{label}</Link></li>
            ))}
          </ul>
        </nav>
      )}
    </section>
  );
}
