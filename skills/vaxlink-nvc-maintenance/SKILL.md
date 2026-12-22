---
name: vaxlink-nvc-maintenance
description: Maintain VaxLink GS1 barcode parsing, vaccine metadata lookup, NVC bundle refresh, and inventory mapping. Use when working on popup-parser.js, worker/catalogue/, lookupVaccineInfo, bundle fetches, expiry logic, or barcode-to-lot enrichment in apps/extension.
---

# VaxLink NVC maintenance

## The two catalogues

PHAC publishes the official NVC bundle. VaxLink caches it as downloaded and builds lookup indexes locally. WDGPH ships its approved mappings in `apps/extension/worker/catalogue/catalogue-overlay.json`. The worker and offline audit reconcile them against the same official indexes. Each new worker reads the overlay from its installed extension, including when the NVC responds with HTTP 304. The publisher, checksum and release version of the cached NVC stay separate from the overlay version.

The overlay is a FHIR R4 collection Bundle. Its four complete CodeSystems declare their properties, publisher and a common independent version. All canonical URLs begin with `https://phiz.ca/fhir/CodeSystem/`. The GTIN CodeSystem includes package identifiers absent from PHAC's terminology, which a FHIR supplement cannot add. The lot associations CodeSystem covers corrections to existing lots and reviewed additions for missing lots. The products CodeSystem supplies reviewed products whose DIN the NVC does not list. [FHIR CodeSystem properties and supplements](https://hl7.org/fhir/R4/codesystem.html)

Choose the [overlay intent](../../CONTRIBUTING.md#overlay-intents) for the rule's CodeSystem. Keep the rationale and verification history in the PR.

## Add a Canadian package

1. Have a medication coordinator check the Canadian label and package barcode. Record the product name, strength, volume, presentation, eight-digit DIN, full GTIN, package level and quantity on the evidence record. Separate the carton and each inner package. Keep the reference accessible to reviewers. Crop out client information and serial numbers before sharing any evidence.
2. Fetch the official bundle with `./scripts/fetch-nvc.sh tmp/nvc.json`. Look up the exact GTIN in `nvc-gtin` and the DIN in the Tradename ValueSet. Confirm that the clinical presentation agrees with the label. A shared DIN needs additional evidence for the intended tradename concept. Hold the entry for review if the evidence disagrees.
3. For a missing GTIN, add a concept to `vaxlink-gtin` with intent `addition`. For an existing GTIN whose DIN covers several presentations, use `disambiguation`, link the reviewed tradename and record the package fields that distinguish it. A change to those fields will trigger review. Preserve leading zeros. A GTIN has 14 digits including its check digit.
4. Use `display` for the package name. Add a `definition` only when it explains a distinction the name leaves out, such as which barcode carries the lot and expiry. Set `nvcVersions` to the releases where the mapping applies.
5. Increase `version` on all three CodeSystems together. In the PR, identify each affected code, explain the discrepancy and cite the sources or stock checks, including dates when known. Record the NVC release checked. Keep pending proposals out of the shipped overlay. The [catalogue dashboard](https://github.com/WDGPH/VaxLink/issues/150) reports the latest automated check.

### Example data-only change

Suppose a coordinator has verified a new Canadian immune globulin carton against its label and the NVC lists exactly one presentation for its DIN. The following is a complete fictional concept for a practice checkout. The identifiers and product are sample data. Substitute the actual Canadian package evidence and matching NVC DIN for a live PR.

```json
{
  "code": "00000000000017",
  "display": "Example immune globulin carton",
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
    { "code": "nvcVersions", "valueString": "1.142+" }
  ]
}
```

Append the concept to the GTIN CodeSystem, bump all three versions, and run the audit below. Check the new entry in the Markdown output. The official-only result should be unidentified and the reviewed result should resolve to the presentation on the evidence record. Check the reported Agent separately. With only the GTIN, the lot status should still be missing. A scanned lot gains expiry or shelf-life information only through the existing official lot lookup. The original barcode expiry stays on the scan. A second carton or inner package with its own GTIN needs its own record and evidence. Package quantities never set the number of clinical doses or inventory units.

## Properties and lot associations

- `drugIdentificationNumber`, `brand`, `brandFrench`, `shortDescriptionEnglish`, `shortDescriptionFrench`, `packageLevel`, `rxDosageForm`, `size`, `sizeUOM`, and `totalUnits` follow the NVC GTIN definitions. Omit unknown fields. Each package record stands on its own.
- For an explicit target, use the NVC `nvc-linked-tradename-concept` extension and the SNOMED CT Canadian edition coding system shown on the shipped entries. Local `expectedGeneric` can guard the target's linked generic concept. Repeated `expectedTradename` properties describe the candidate set the reviewer assessed.
- For a correction to an existing lot, use `correction` and the case-sensitive upstream concept code as the local code. Repeat it in `sourceLot` with the upstream lot CodeSystem URL. Include the printed `lotNumber`, exact DIN, original tradename links and reviewed target. Confirm those fields on the **same** upstream concept. A reused printed number cannot establish which batch was reviewed.
- Before NVC 1.140 a listed release may lack the entire GS1 table. Package disambiguation then requires the reviewed DIN, target and exact candidate set. A missing row in a published table or a missing table from 1.140 onward cannot establish a presentation.

## Review a missing lot

Check the exact lot number against the current NVC. Confirm the DIN and presentation, including strength or volume, using the Canadian package or an authoritative stock record. Check for reused numbers and competing presentations. Review any missing GTIN independently. A support report alone cannot establish a mapping.

If the NVC does not list the DIN at all, add a `vaxlink-products` concept first with the next `product-NNN` ID, `intent` set to `addition`, the DIN, a display name, the `genericConcept` that Panorama records, and `nvcVersions`. Map that concept to its Panorama Agent in `apps/extension/shared/panorama-agent-codes.js`. Lot additions for the product name it in the tradename extension with system `https://phiz.ca/fhir/CodeSystem/vaxlink-products` and omit `expectedGeneric`.

For a confirmed gap, add a concept to `vaxlink-lot-associations` with the next `addition-NNN` ID and `intent` set to `addition`. Supply the exact case-sensitive `lotNumber` string, `drugIdentificationNumber`, the linked tradename extension, `expectedGeneric` and `nvcVersions`. Omit `gtin`, `sourceLot`, `expectedTradename` and all expiry fields. Keep one entry per lot and bump all three versions together.

Test the lot alone and with each compatible GTIN. The NVC lot must remain missing and expiry unverified. A scanned GTIN must independently resolve to the same presentation. Check that an unknown, ambiguous or conflicting barcode cannot use the local addition. Any upstream record for that lot prevents the local addition from applying. Investigate conflicting or reused numbers before retirement.

## Set the applicable NVC releases

Each package, lot and presentation rule needs one `nvcVersions` string. Use the earliest release for which evidence supports the rule. Record any uncertainty about older releases in the PR. A missing or unreadable NVC version disables local corrections. The usual evidence checks still apply within an interval.

| Example               | Eligible releases                      |
| --------------------- | -------------------------------------- |
| `1.100`               | Only that release                      |
| `1.140+`              | 1.140 and later                        |
| `1.140-1.142, 1.145+` | 1.140 through 1.142, then 1.145 onward |

Use ordered, non-overlapping intervals. Close an interval at the last affected version after confirming the official result in the next release. If the problem returns, append a new interval to the same concept. Check the boundary releases and intervening gap when snapshots are available. The dashboard flags possible regressions after retirement for review. It never reactivates a correction.

## Review a presentation

Assign each presentation concept a permanent `<intent>-<NNN>` code, such as `equivalence-001`. Number each intent separately. Keep the same code across releases and never recycle it. The resolver uses the explicit `intent` property and the linked concepts to apply the rule.

Record one `expectedGeneric` and each `expectedTradename`. For `equivalence`, include the exact DIN and its complete set of tradenames. Cite the supplier transfer in the PR. Maintain Panorama Agent translations separately.

Check each product under the rule ID in the dashboard or offline audit. Labels use the NVC name as the baseline. Equivalence rows show how the resolution status changes. Review unchanged labels for retirement and investigate missing or conflicting names.

## Reconcile a release

```sh
./scripts/fetch-nvc.sh tmp/nvc.json
node scripts/nvc-agent-audit.js tmp/nvc.json --json > tmp/catalogue-audit.json
node scripts/nvc-agent-audit.js tmp/nvc.json
```

Compare the official-only, single-entry and full-overlay decisions. A change from a resolved presentation to ambiguity when a mapping is removed is evidence that the mapping still matters. On a contradiction, inspect the raw GTIN properties, DIN-specific presentations, exact lot code and the evidence in the PR that introduced or changed the rule. Resolve discrepancies with the coordinator or ask PHAC to correct the source. If the official result now stands on its own, check supported older releases and close the interval in a reviewed PR. The audit leaves the data in place.

Read the official package coverage and the local additions separately. A reviewed package can identify a Beyfortus presentation even when PHAC has no barcode for that package. A batch match still requires official lot evidence. The dashboard flags removal candidates using the official lookup. Use the audit JSON for the underlying comparisons.

Keep GS1 parsing strict, retain last-known-good official catalogue recovery and preserve the Inventory CSV columns. Keep downloaded snapshots, packaging photos and experimental reports outside the extension package.
