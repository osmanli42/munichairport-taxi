// Title / description suggestions written by Claude. Goes through the same monthly limit and usage
// log as the other paid services; nothing is published here — a suggestion is only a draft until the
// admin (or an autopilot rule set to "Otomatik") applies it, and checkMeta() runs in both cases.
// Sent to Claude: page path, current title/description and search queries. No customer data.

import { meteredAi } from './providers';
import { checkMeta, DESC_MAX, localeOf, TITLE_MAX, toTemplate, varsFor } from './overrides';

const MODEL = 'claude-opus-5-6';
const USD_PER_MTOK = { input: 4, output: 20 };

export type MetaIdea = { title: string; description: string; why: string; warnings: string[] };

const SCHEMA = {
  type: 'object',
  properties: {
    variants: {
      type: 'array',
      items: {
        type: 'object',
        properties: { title: { type: 'string' }, description: { type: 'string' }, why: { type: 'string' } },
        required: ['title', 'description', 'why'], additionalProperties: false,
      },
    },
  },
  required: ['variants'], additionalProperties: false,
} as const;

const SYSTEM = `You write Google result titles and meta descriptions for flughafen-muenchen.taxi, a licensed taxi and airport transfer company in Freising next to Munich Airport (MUC).

Facts you may use: fixed price shown before booking, 24/7, flight monitoring, driver meets the guest in the terminal, estate car / van / large taxi for up to 8 people, child seats free on request, pay the driver in cash or by card, free cancellation up to 3 hours before pickup, booking online or by phone / WhatsApp.

Rules:
- Write title and description in the page language you are given. Put the main search query near the start of the title, in natural wording.
- Title: at most ${TITLE_MAX} characters. Description: 120 to ${DESC_MAX} characters, one or two sentences with a concrete benefit and a clear next step.
- Never write a price as a number. If the placeholder {preis} is offered, use it where a price helps ("ab {preis}"); it is replaced by about 7 characters. Use only the placeholders you are offered.
- Do not claim discounts, percentages, "cheapest", "best price", "No. 1", "without taximeter", an instant booking confirmation, ratings or review counts.
- No emojis, no ALL CAPS, no exclamation marks in a row.
- The variants must differ in their angle (for example price certainty, punctuality and flight monitoring, group size and luggage).
- "why" is one short sentence in Turkish for the shop owner: what this variant does better. Plain words.`;

export async function suggestMeta(input: { path: string; title: string; description: string; queries: Array<{ query: string; impressions: number; position: number }>; focus?: string }): Promise<MetaIdea[]> {
  const lang = { de: 'German', en: 'English', tr: 'Turkish' }[localeOf(input.path)];
  const vars = varsFor(input.path);
  const user = [
    `Page: ${input.path}`,
    `Page language: ${lang}`,
    `Current title: ${toTemplate(input.path, input.title) || '(none)'}`,
    `Current description: ${toTemplate(input.path, input.description) || '(none)'}`,
    vars.length ? `Placeholders offered: ${vars.map((v) => `{${v.name}}`).join(', ')}` : 'Placeholders offered: none. Do not mention a price.',
    input.focus ? `Main search query to target: ${input.focus}` : '',
    input.queries.length ? `Search queries that already show this page (28 days):\n${input.queries.slice(0, 12).map((q) => `- ${q.query} (${q.impressions} impressions, average position ${q.position.toFixed(1)})`).join('\n')}` : 'No search data for this page yet.',
    'Write exactly 3 variants.',
  ].filter(Boolean).join('\n');

  const ideas = await meteredAi(async (apiKey) => {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    let res;
    try {
      res = await new Anthropic({ apiKey, timeout: 90_000 }).beta.messages.create({
        model: MODEL,
        max_tokens: 8000,
        // If the safety filter declines by mistake, the API retries on its default fallback model.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA as unknown as Record<string, unknown> } },
        system: SYSTEM,
        messages: [{ role: 'user', content: user }],
      });
    } catch (e: any) {
      if (e instanceof Anthropic.AuthenticationError) throw new Error('Anahtar kabul edilmedi');
      if (e instanceof Anthropic.RateLimitError) throw new Error('Şu an çok yoğun, birazdan tekrar dene');
      if (e instanceof Anthropic.APIConnectionError) throw new Error('Claude\'a ulaşılamadı');
      if (/credit balance/i.test(String(e?.message))) throw new Error('Claude hesabında bakiye yok. platform.claude.com → Billing sayfasından yükle.');
      throw e;
    }
    const cost = (res.usage.input_tokens * USD_PER_MTOK.input + res.usage.output_tokens * USD_PER_MTOK.output) / 1e6;
    let variants: Array<{ title: string; description: string; why: string }> = [];
    if (res.stop_reason === 'end_turn') {
      const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
      try { variants = JSON.parse(text).variants || []; } catch { /* handled below: the call is still logged with its cost */ }
    }
    return { value: variants, units: res.usage.input_tokens + res.usage.output_tokens, cost };
  });
  // The model can miss a rule; only texts that pass our own check are shown.
  const ok = ideas
    .map((v) => ({ title: String(v.title || '').trim(), description: String(v.description || '').trim(), why: String(v.why || '').trim() }))
    .map((v) => ({ ...v, check: checkMeta(input.path, v.title, v.description) }))
    .filter((v) => v.title && v.description && !v.check.errors.length)
    .map(({ check, ...v }) => ({ ...v, warnings: check.warnings }));
  if (!ok.length) throw new Error('Claude kullanılabilir bir öneri vermedi. Tekrar dene.');
  return ok;
}
