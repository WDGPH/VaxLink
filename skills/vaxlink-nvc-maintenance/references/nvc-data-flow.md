# NVC Data Flow

## Core sources

- Default bundle source: `https://nvc-cnv.canada.ca/fhir/v2/Bundle/NVC`
- Run the catalogue Agent audit as described in `CONTRIBUTING.md`. Review
  confirmed gaps by concept code and check uncertainty separately. Correction
  comparisons apply to the downloaded snapshot.
- Local fetch script: `scripts/fetch-nvc.sh`
- Extension lookup path: `lookupVaccineInfo` in `worker/catalogue/`

## Parsing and enrichment

- Parse GS1 AIs `01`, `10`, `17`, and `21`.
- Keep barcode parsing separate from bundle enrichment.
- Resolve product identity and batch compatibility separately. A confirmed
  product can have an unmatched batch. Enrich expiry only from a compatible
  matched batch and keep barcode expiry separately.
- Keep the original missing-lot marker when a barcode identifies Inventory
  stock without a lot. Clinical use still needs the scanned lot.
- Keep the product code and lot available when deciding the formulation. Labels
  can omit the formulation, and the same strength can mean different things
  across brands. Check pediatric, adult and dialysis cases against the catalogue
  when changing classification rules.

## Inventory expectations

- Keep raw barcode, lot, expiry, and source fields stable.
- Preserve `scanned_at` and derived timestamps when present.
- Keep export columns consistent unless a consumer change is coordinated.

## Update rules

1. Refresh the bundle locally.
2. Verify lookup behavior against a known lot.
3. Keep the previous bundle if the refresh fails.
4. Never commit raw NVC bundle snapshots.
