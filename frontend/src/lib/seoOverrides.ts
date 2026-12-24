import type { Metadata } from 'next';

// Google title / description set in the admin (SEO → Sayfalar) or by the SEO autopilot.
// Without an active entry, when the API is down, or when a placeholder has no value, the page keeps
// its built-in text.
const _API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api';
const API_URL = _API.endsWith('/api') ? _API : `${_API}/api`;

async function load(): Promise<Record<string, { t?: string; d?: string }>> {
  try {
    const r = await fetch(`${API_URL}/seo/overrides`, { next: { revalidate: 60 }, signal: AbortSignal.timeout(1500) });
    return r.ok ? await r.json() : {};
  } catch {
    return {};
  }
}

/** vars: live values for {preis}, {km}, {min}; only called when the text uses a placeholder. */
export async function withSeoOverride(base: Metadata, locale: string, path: string, vars?: () => Promise<Record<string, string | undefined>>): Promise<Metadata> {
  const key = locale === 'de' ? path : `/${locale}${path === '/' ? '' : path}`;
  const o = (await load())[key];
  if (!o) return base;
  const values = vars && /\{\w+\}/.test(`${o.t || ''}${o.d || ''}`) ? await vars().catch(() => ({} as Record<string, string | undefined>)) : {};
  const fill = (s?: string) => {
    if (!s) return undefined;
    let complete = true;
    const text = s.replace(/\{(\w+)\}/g, (_m, name: string) => { const v = values[name]; if (!v) complete = false; return v || ''; });
    return complete ? text : undefined;
  };
  const title = fill(o.t);
  const description = fill(o.d);
  return {
    ...base,
    ...(title ? { title: { absolute: title } } : {}),
    ...(description ? { description } : {}),
    ...(base.openGraph ? { openGraph: { ...base.openGraph, ...(title ? { title } : {}), ...(description ? { description } : {}) } } : {}),
  };
}
