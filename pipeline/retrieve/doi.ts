// T-05: DOI resolution. Crossref gives metadata and (sometimes) an abstract; the doi.org handle API
// is the authority on whether a DOI exists at all (so DataCite DOIs, e.g. Zenodo, are not called fake).
// Endpoints/fields below should be checked against current Crossref and DOI Foundation docs.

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

const encodeDoi = (doi: string) => encodeURI(doi).replace(/[#?]/g, (c) => encodeURIComponent(c));

async function getJson(url: string, opts: DoiOptions): Promise<{ status: number; json: any }> {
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
    const { status, json } = await getJson(`https://api.crossref.org/works/${encodeDoi(doi)}`, opts);
    if (status === 404) return { kind: 'not_found' };
    const m = json?.message;
    if (status !== 200 || !m) return { kind: 'error', detail: `crossref_http_${status}` };
    const parts: number[] | undefined = m.issued?.['date-parts']?.[0];
    const abstract = typeof m.abstract === 'string' ? stripTags(m.abstract).replace(/^abstract\s*/i, '') : null;
    return {
      kind: 'found',
      work: {
        title: m.title?.[0] ?? null,
        journal: m['container-title']?.[0] ?? null,
        authors: (m.author ?? []).map((a: any) => [a.given, a.family].filter(Boolean).join(' ')).filter(Boolean),
        publishedAt: parts?.length ? parts.map((n, i) => (i === 0 ? String(n) : String(n).padStart(2, '0'))).join('-') : null,
        abstract: abstract && abstract.length > 0 ? abstract : null,
        url: typeof m.URL === 'string' ? m.URL : null,
        type: m.type ?? null,
        updatedBy: (m['updated-by'] ?? []).map((u: any) => ({ type: String(u.type ?? 'update'), doi: u.DOI ?? null })),
      },
    };
  } catch (e) {
    return { kind: 'error', detail: (e as Error).name === 'AbortError' ? 'crossref_timeout' : 'crossref_network_error' };
  }
}

/** doi.org handle API: responseCode 1 = exists, 100 = handle not found. */
export async function checkHandle(doi: string, opts: DoiOptions = {}): Promise<HandleResult> {
  try {
    const { status, json } = await getJson(`https://doi.org/api/handles/${encodeDoi(doi)}`, opts);
    if (json?.responseCode === 1) return 'exists';
    if (json?.responseCode === 100 || status === 404) return 'not_found';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}
