# Information Verifier: T-01 to T-06

Status: Track P prototype covering T-01 to T-06. Gemini is the active MVP LLM provider; the Anthropic adapter is retained but not wired into the CLI. Unit-test and typecheck status must be confirmed in the current environment before review.

## Setup
    npm install
    npm run typecheck && npm test
    npm run fixtures            # regenerates schemas/fixtures/workspace.sample.json
    # PowerShell
    $env:GEMINI_API_KEY = "your-gemini-api-key"
    $env:VERIFIER_CONTACT_EMAIL = "you@example.org"
    npx tsx pipeline/cli.ts answer.txt > report.json  # VERIFIER_MODEL defaults to gemini-3.8-flash

Dependencies: zod 3.x, jsdom, @mozilla/readability, @google/genai. The @anthropic-ai/sdk dependency and adapter are retained but inactive for the MVP. Dev: typescript, vitest, tsx.

## Layout and ownership
| Path | Owner | What |
|---|---|---|
| schemas/ | shared (both approve changes) | T-01 contract: constants, zod schemas, verdict roll-up, headline |
| schemas/fixtures/ | shared | fictional sample workspace for the UI (Track U builds on this) |
| pipeline/citations/parse.ts | P | T-04 deterministic citation parsing and claim-to-citation linking |
| pipeline/extract.ts, prompts/ | P | T-04 claim extraction (LLM returns verbatim spans only) |
| pipeline/retrieve/ | P | T-05 fetch, DOI resolution, passage splitting |
| pipeline/stance.ts, prompts/evaluate-stance.ts | P | T-06 stance classification and exact quote verification |
| pipeline/run.ts, cli.ts | P | assembles a schema-valid Report (credibility and topic still stubbed) |

## What the schema enforces (hard gates, checked on every parse)
- a stored quote is `verified: true` and appears verbatim in the passage it cites
- a claim's text is a verbatim slice of the input text at its span
- a claim's verdict and reason codes equal the code roll-up of its citation outcomes
- the headline text is built by `buildHeadline()` from the counts
- `fetch.status` is `ok` exactly when there are passages; failed fetches map to `not_accessible` or `citation_not_found`

## For Track U
- Build against `schemas/fixtures/workspace.sample.json` (two reports, one thread with chat, one empty thread). It covers every outcome, verdict and reason code.
- `CheckRequestSchema` / `CheckResponseSchema` in schemas/index.ts are the API contract. Streaming events come with T-12.
- `report.meta.stubbedStages` lists stages not built yet. T-06 evaluates readable sources against retrieved passages. Quotes are stored only after exact code verification. The current dev banner remains while credibility and topic stages are stubbed.
- T-06 smoke evaluation: set `GEMINI_API_KEY`, then run `npm run eval:stance`. It prints stance accuracy and false-support rate over a small synthetic smoke set; T-09's cross-labelled 40-item set remains the formal benchmark.
- UI strings you need per `fetch.status` (ok, not_found, blocked, paywalled, timeout, unsupported_content, network_error, no_locator) and per reason code. `fetch.detail` has finer machine-readable notes (e.g. `pdf`, `dns_not_found`, `crossref_abstract_only`).
- Unrated is not Tier 4: show unrated sources as "not in our source list".

## Decisions made in T-01 to T-06 (please confirm)
1. A reference with no URL or DOI (author/title only) becomes `not_accessible` with `fetch.status = no_locator`. It cannot be checked until search mode exists.
2. Support from a Tier 4 source does not count: the claim becomes insufficient evidence with `ONLY_LOW_TIER_SOURCES`. Unrated sources are not penalised. (Refines the brief, which left this code undefined.)
3. Citations are linked to claims by code (position within the claim's sentence, plus markers directly after the full stop), never by the model. A trailing marker attaches to every claim in that sentence.
4. A DOI is called not found only if Crossref says no AND the doi.org handle API says no, so DataCite DOIs are not flagged as fabricated. Crossref or DOI-system outages never produce "not found".
5. When a DOI's page is unreadable, the Crossref abstract (if at least 80 characters) is used as the passage source (`fetch.detail = crossref_abstract_only`, passages have `origin = crossref_abstract`).
6. The verdict roll-up lives in schemas/ (not pipeline/) because the schema uses it to reject inconsistent reports. T-11 reuses it.
7. Passage ids are unique within a citation (`p1`, `p2`...), not across the report. Address a passage as citation id + passage id.

## Known limitations
- PDFs are not read (`unsupported_content`, detail `pdf`). Many government and journal sources are PDFs: check how often this hits in the eval set before deciding whether to add extraction.
- SSRF guard blocks IP literals, local names, single-label hosts, and re-checks each redirect hop. It cannot detect a public hostname that resolves to a private address: deploy where there is no internal network to reach.
- JS-rendered pages with little server-side text come back as `unsupported_content` (`little_text_extracted`); paywall detection is a heuristic.
- Soft 404s (HTTP 200 with a "not found" page) are not detected; T-06 may classify their page text as `does_not_address`, but there is no dedicated soft-404 detector.
- Sentence-window linking ends early at abbreviations such as "e.g. ".
- Claims are capped at 5 and citations at 4 per claim (LIMITS in schemas/constants.ts); extra ones are dropped silently for now. T-11 should report the cap in the UI.
- Pages are decoded as UTF-8 regardless of declared charset.
- T-06 sends at most 24 keyword-overlap-ranked passages per citation to the stance model; all passages remain in the report, but evidence outside the prompt selection cannot influence the stance.

## Not verified yet (needs your network and keys)
- Live calls: Crossref `/works/{doi}` (`updated-by` field name), doi.org `/api/handles/{doi}`, real pages through Readability.
- `pipeline/llm.gemini.ts`, T-06 and the stance smoke evaluation against the live Gemini API using `GEMINI_API_KEY`. The CLI uses Gemini at temperature 0.1; `VERIFIER_MODEL` overrides the default `gemini-3.8-flash`. Run `npm run eval:stance` to measure the smoke-set false-support rate.
- Quality of claim extraction on real AI answers. Run the CLI on 5 to 10 real answers and read the claim spans and links by hand before trusting it.
