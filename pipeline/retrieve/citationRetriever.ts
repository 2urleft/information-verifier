// T-05: the Retriever for citation mode (fetch what the text cites). A SearchRetriever can implement the
// same interface after the 2-day MVP; everything downstream of retrieval is shared.
import type { FetchInfo, Passage } from '../../schemas';
import type { CitationCandidate } from '../citations/parse';
import { checkHandle, lookupCrossref, type CrossrefWork, type DoiOptions } from './doi';
import { domainOf, fetchPage, type FetchPageOptions, type PageMeta } from './fetchPage';
import { splitPassages } from './passages';

export interface RetrievedDocument {
  fetch: FetchInfo;
  /** non-empty exactly when fetch.status === 'ok' */
  passages: Passage[];
  /** registrable-ish host of the final URL; null when nothing was reachable */
  domain: string | null;
  /** page metadata and Crossref record: inputs for the credibility signals (T-07) */
  page: PageMeta | null;
  crossref: CrossrefWork | null;
}

export interface Retriever {
  retrieve(c: Pick<CitationCandidate, 'url' | 'doi'>): Promise<RetrievedDocument>;
}

export interface CitationRetrieverDeps {
  fetchPage?: typeof fetchPage;
  lookupCrossref?: typeof lookupCrossref;
  checkHandle?: typeof checkHandle;
  pageOptions?: FetchPageOptions;
  doiOptions?: DoiOptions;
}

const info = (status: FetchInfo['status'], detail: string | null, httpStatus: number | null = null, finalUrl: string | null = null): FetchInfo => ({
  status,
  httpStatus,
  finalUrl,
  detail,
});

export class CitationRetriever implements Retriever {
  constructor(private deps: CitationRetrieverDeps = {}) {}

  async retrieve(c: Pick<CitationCandidate, 'url' | 'doi'>): Promise<RetrievedDocument> {
    const getPage = this.deps.fetchPage ?? fetchPage;
    const crossrefLookup = this.deps.lookupCrossref ?? lookupCrossref;
    const handleCheck = this.deps.checkHandle ?? checkHandle;

    let crossref: CrossrefWork | null = null;
    let doiRegistered = false;
    if (c.doi) {
      const r = await crossrefLookup(c.doi, this.deps.doiOptions);
      if (r.kind === 'found') {
        crossref = r.work;
        doiRegistered = true;
      } else if (r.kind === 'not_found') {
        // Not in Crossref: could be a DataCite DOI. Only call it fabricated if the DOI system also says no.
        const h = await handleCheck(c.doi, this.deps.doiOptions);
        if (h === 'not_found') {
          return { fetch: info('not_found', 'doi_not_registered'), passages: [], domain: null, page: null, crossref: null };
        }
        doiRegistered = h === 'exists';
      }
    }

    const url = c.url ?? crossref?.url ?? (c.doi ? `https://doi.org/${c.doi}` : null);
    if (!url) {
      return { fetch: info('no_locator', 'reference_has_no_url_or_doi'), passages: [], domain: null, page: null, crossref };
    }

    const page = await getPage(url, this.deps.pageOptions);
    const domain = domainOf(page.fetch.finalUrl ?? url);
    if (page.fetch.status === 'ok' && page.text) {
      return { fetch: page.fetch, passages: splitPassages(page.text, 'page'), domain, page: page.meta, crossref };
    }

    // Page unreadable (paywall, PDF, blocked): fall back to the Crossref abstract when there is one.
    if (crossref?.abstract && crossref.abstract.length >= 80) {
      return {
        fetch: info('ok', 'crossref_abstract_only', page.fetch.httpStatus, page.fetch.finalUrl),
        passages: splitPassages(crossref.abstract, 'crossref_abstract'),
        domain,
        page: page.meta,
        crossref,
      };
    }

    let failed = page.fetch;
    if (doiRegistered && failed.status === 'not_found') {
      // The DOI exists, so the citation is not fabricated; its landing page is just unavailable.
      failed = { ...failed, status: 'network_error', detail: 'doi_registered_landing_page_missing' };
    }
    return { fetch: failed, passages: [], domain, page: page.meta, crossref };
  }
}
