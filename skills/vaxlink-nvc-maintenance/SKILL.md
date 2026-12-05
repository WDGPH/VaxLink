---
name: vaxlink-nvc-maintenance
description: Maintain VaxLink GS1 barcode parsing, vaccine metadata lookup, NVC bundle refresh, and inventory mapping. Use when working on popup-parser.js, worker/catalogue/, lookupVaccineInfo, bundle fetches, expiry logic, or barcode-to-lot enrichment in apps/extension.
---

# VaxLink NVC maintenance

## The two catalogues

PHAC publishes the official NVC bundle. VaxLink caches it as downloaded and builds lookup indexes locally. WDGPH ships its reviewed associations in `apps/extension/worker/catalogue/catalogue-overlay.json`. The worker and offline audit reconcile them against the same official indexes. Each new worker reads the overlay from its installed extension, including when the NVC responds with HTTP 304. The publisher, checksum and release version of the cached NVC stay separate from the overlay version.

The overlay is a FHIR R4 collection Bundle. Its two complete CodeSystems declare their properties, publisher and a common independent version. Both canonical URLs begin with `https://phiz.ca/fhir/CodeSystem/`. The GTIN CodeSystem includes package identifiers absent from PHAC's terminology, which a FHIR supplement cannot add. Each code in the lot associations CodeSystem represents a decision about an existing NVC concept. [FHIR CodeSystem properties and supplements](https://hl7.org/fhir/R4/codesystem.html)

## Add a Canadian package

1. Have a medication coordinator check the Canadian label and package barcode. Record the product name, strength, volume, presentation, eight-digit DIN, full GTIN, package level and quantity on the evidence record. Separate the carton and each inner package. Keep the reference accessible to reviewers. Crop out client information and serial numbers before sharing any evidence.
2. Fetch the official bundle with `./scripts/fetch-nvc.sh tmp/nvc.json`. Look up the exact GTIN in `nvc-gtin` and the DIN in the Tradename ValueSet. Confirm that the clinical presentation agrees with the label. A shared DIN needs additional evidence for the intended tradename concept. Hold the entry for review if the evidence disagrees.
3. For a missing GTIN, add a concept to `vaxlink-gtin` with intent `addition`. For an existing GTIN whose DIN covers several presentations, use `disambiguation`, link the reviewed tradename and record the package fields that distinguish it. A change to those fields will trigger review. Preserve leading zeros. A GTIN has 14 digits including its check digit.
4. Record the evidence source, reference, reviewed NVC version and a short explanation in `concept.definition`. Use `verifiedOn` for a known verification date. Mark the mapping `reviewed` when its evidence has been checked. Other statuses are ineligible. Increase `version` on both overlay CodeSystems together and open a data-only PR.

### Example data-only change

Suppose a coordinator has verified a new Canadian immune globulin carton against its label and the NVC lists exactly one presentation for its DIN. The following is a complete fictional concept for a practice checkout. All identifiers, the evidence reference and the product are sample data. Substitute the actual Canadian package evidence and matching NVC DIN for a live PR.

```json
{
  "code": "00000000000017",
  "display": "Example immune globulin carton",
  "definition": "The coordinator checked the labelled DIN and carton barcode. The reviewed NVC release has one presentation for that DIN.",
  "property": [
    {
      "code": "drugIdentificationNumber",
      "valueCoding": {
        "system": "http://hl7.org/fhir/NamingSystem/ca-hc-din",
        "code": "00000001"
      }
    },
    { "code": "packageLevel", "valueString": "CA" },
    { "code": "totalUnits", "valueString": "5" },
    { "code": "intent", "valueCode": "addition" },
    { "code": "reviewStatus", "valueCode": "reviewed" },
    {
      "code": "evidenceSource",
      "valueString": "Medication coordinator packaging review"
    },
    {
      "code": "evidenceReference",
      "valueString": "Example packaging review 42"
    },
    { "code": "reviewedNvcVersion", "valueString": "1.140" }
  ]
}
```

Append the concept to the GTIN CodeSystem, bump both versions, and run the audit below. Check the new entry in the Markdown output. The official-only result should be unidentified and the reviewed result should resolve to the presentation on the evidence record. Check the reported Agent separately. With only the GTIN, the lot status should still be missing. A scanned lot gains expiry or shelf-life information only through the existing official lot lookup. The original barcode expiry stays on the scan. A second carton or inner package with its own GTIN needs its own record and evidence. Package quantities never set the number of clinical doses or inventory units.

## Properties and lot corrections

- `drugIdentificationNumber`, `brand`, `brandFrench`, `shortDescriptionEnglish`, `shortDescriptionFrench`, `packageLevel`, `rxDosageForm`, `size`, `sizeUOM`, and `totalUnits` follow the NVC GTIN definitions. Omit unknown fields. Each package record stands on its own.
- For an explicit target, use the NVC `nvc-linked-tradename-concept` extension and the SNOMED CT Canadian edition coding system shown on the shipped entries. Local `expectedGeneric` can guard the target's linked generic concept. Repeated `expectedTradename` properties describe the candidate set the reviewer assessed.
- For a lot association, use `correction` and the case-sensitive upstream concept code as the local code. Repeat it in `sourceLot` with the upstream lot CodeSystem URL. Include the printed `lotNumber`, exact DIN, original tradename links and reviewed target. Confirm those fields on the **same** upstream concept. A reused printed number cannot establish which batch was reviewed.
- The historical `legacyNvcVersion` entries apply to verified cached releases that predate the whole GTIN table. They require the exact DIN, target and reviewed candidate set. A missing row in a newer GTIN table requires a new review.

## Reconcile a release

```sh
./scripts/fetch-nvc.sh tmp/nvc.json
node scripts/nvc-agent-audit.js tmp/nvc.json --json > tmp/catalogue-audit.json
node scripts/nvc-agent-audit.js tmp/nvc.json
```

Compare the official-only, single-entry and full-overlay decisions. A change from a resolved presentation to ambiguity when a mapping is removed is evidence that the mapping still matters. On a contradiction, inspect the raw GTIN properties, DIN-specific presentations, exact lot code and the evidence referenced by the entry. Resolve discrepancies with the coordinator or ask PHAC to correct the source. If the official result now stands on its own, check supported older releases and open a separate reviewed PR to retire the entry. The audit leaves the data in place.

The audit uses the same bundle for experimental GS1 comparisons and the reviewed overlay assessment. Read the official package coverage and supplemental package findings together. For example, a reviewed Beyfortus syringe barcode may identify the presentation even when PHAC has no GTIN record for that package. A batch match still requires an official lot. Before retiring a reviewed association, check the package label and older supported releases. Use `--presentations-only` to inspect the package evidence separately.

Keep GS1 parsing strict, retain last-known-good official catalogue recovery and preserve the Inventory CSV columns and legacy queue records. Keep downloaded snapshots, packaging photos and experimental reports outside the extension package.
