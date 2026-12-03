// T-05: DOI resolution. Crossref gives metadata and (sometimes) an abstract; the doi.org handle API
// is the authority on whether a DOI exists at all (so DataCite DOIs, e.g. Zenodo, are not called fake).
// Response boundaries are validated against the fields consumed below; unknown provider fields are ignored.
import { z } from 'zod';

export interface CrossrefWork {
  title: string | null;
  journal: string | null;
  authors: string[];
  publishedAt: string | null;
  abstract: string | null;
  url: string | null;
  type: string | null;
  updatedBy: Array<{ type: string; doi: string | null }>;
}

export type CrossrefResult = { kind: 'found'; work: CrossrefWork } | { kind: 'not_found' } | { kind: 'error'; detail: string };
export type HandleResult = 'exists' | 'not_found' | 'unknown';

export interface DoiOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  contactEmail?: string;
}

const encodeCrossrefDoi = (doi: string) => encodeURIComponent(doi);
const encodeHandleDoi = (doi: string) => encodeURI(doi).replace(/[#?]/g, (c) => encodeURIComponent(c));

const CrossrefAuthorSchema = z.object({
  given: z.string().nullish(),
  family: z.string().nullish(),
}).passthrough();

const CrossrefMessageSchema = z.object({
  title: z.array(z.string()).nullish(),
  'container-title': z.array(z.string()).nullish(),
  author: z.array(CrossrefAuthorSchema).nullish(),
  issued: z.object({
    'date-parts': z.array(z.array(z.number())).nullish(),
  }).passthrough().nullish(),
  abstract: z.string().nullish(),
  URL: z.string().url().nullish(),
  type: z.string().nullish(),
  'updated-by': z.array(z.object({
    type: z.string().nullish(),
    DOI: z.string().nullish(),
  }).passthrough()).nullish(),
}).passthrough();

const CrossrefResponseSchema = z.object({ message: CrossrefMessageSchema }).passthrough();
const HandleResponseSchema = z.object({ responseCode: z.number().int() }).passthrough();

async function getJson(url: string, opts: DoiOptions): Promise<{ status: number; json: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 8000);
  try {
    const email = opts.contactEmail ?? process.env.VERIFIER_CONTACT_EMAIL;
    const res = await (opts.fetchImpl ?? fetch)(url, {
      signal: controller.signal,
      headers: { 'user-agent': `InformationVerifier/0.1${email ? ` (mailto:${email})` : ''}`, accept: 'application/json' },
    });
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      /* non-JSON body */
    }
    return { status: res.status, json };
  } finally {
    clearTimeout(timer);
  }
}

const stripTags = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

export async function lookupCrossref(doi: string, opts: DoiOptions = {}): Promise<CrossrefResult> {
  try {
    const { status, json } = await getJson(`https://api.crossref.org/works/${encodeCrossrefDoi(doi)}`, opts);
    if (status === 404) return { kind: 'not_found' };
    if (status !== 200) return { kind: 'error', detail: `crossref_http_${status}` };
    const parsed = CrossrefResponseSchema.safeParse(json);
    if (!parsed.success) return { kind: 'error', detail: 'crossref_invalid_response' };

    const m = parsed.data.message;
    const parts = m.issued?.['date-parts']?.[0];
    const abstract = typeof m.abstract === 'string' ? stripTags(m.abstract).replace(/^abstract\s*/i, '') : null;
    return {
      kind: 'found',
      work: {
        title: m.title?.[0] ?? null,
        journal: m['container-title']?.[0] ?? null,
        authors: (m.author ?? []).map((a) => [a.given, a.family].filter(Boolean).join(' ')).filter(Boolean),
        publishedAt: parts?.length ? parts.map((n, i) => (i === 0 ? String(n) : String(n).padStart(2, '0'))).join('-') : null,
        abstract: abstract && abstract.length > 0 ? abstract : null,
        url: typeof m.URL === 'string' ? m.URL : null,
        type: m.type ?? null,
        updatedBy: (m['updated-by'] ?? []).map((u) => ({ type: String(u.type ?? 'update'), doi: u.DOI ?? null })),
      },
    };
  } catch (e) {
    return { kind: 'error', detail: (e as Error).name === 'AbortError' ? 'crossref_timeout' : 'crossref_network_error' };
  }
}

/** Handle API: 1 = exists, 100 = not found, 200 = exists but has no descriptive values. */
export async function checkHandle(doi: string, opts: DoiOptions = {}): Promise<HandleResult> {
  try {
    const { status, json } = await getJson(`https://doi.org/api/handles/${encodeHandleDoi(doi)}`, opts);
    const parsed = HandleResponseSchema.safeParse(json);
    if (!parsed.success) return 'unknown';

    // Handle responseCode 200 means the DOI record exists but has no descriptive values.
    if (status === 200 && (parsed.data.responseCode === 1 || parsed.data.responseCode === 200)) return 'exists';
    if (status === 404 && parsed.data.responseCode === 100) return 'not_found';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}
