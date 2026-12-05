import { summarizeAmbiguousLots } from './nvc-presentation-lots.js';
import { summarizeEnrichment } from './nvc-presentation-enrichment.js';

const strategies = {
  A: 'Official DIN only',
  B: 'Production with reviewed overlay',
  C: 'Formulation',
  D: 'Quantity, concentration and volume',
  E: 'Combined evidence',
  F: 'Combined evidence and lot'
};
const established = (result) =>
  ['equivalent', 'resolved'].includes(result.status);
const matched = (result) =>
  established(result) && result.lotStatus === 'matched';

export function summarizePresentations(
  catalogue,
  indexes,
  effectiveIndexes,
  api,
  date,
  unavailable
) {
  const { rows, candidates } = catalogue;
  const limitations = [...(catalogue.experimentIntegrity?.issues || [])];
  if (unavailable) limitations.push(unavailable);
  const status =
    !rows.length || unavailable
      ? 'unavailable'
      : limitations.length
        ? 'incomplete'
        : 'complete';
  const counts = {};
  const changes = {};
  const lotComparison = {
    assessable: Boolean(indexes),
    productionMatched: 0,
    sameIdentityMatched: 0,
    differentIdentityMatched: 0,
    noLongerMatched: 0,
    newlyMatched: 0,
    productionConflictToMatch: 0
  };
  for (const key of Object.keys(strategies)) {
    const tally = {
      resolved: 0,
      equivalent: 0,
      ambiguous: 0,
      review: 0,
      unidentified: 0,
      unavailable: 0,
      total: 0
    };
    const delta = {
      newlyResolved: [],
      lostResolution: [],
      differentIdentity: [],
      agentChanged: []
    };
    for (const row of rows) {
      if (key === 'F') {
        for (const { lots, result, baseline } of row.scenarioGroups) {
          tally[result.status] += lots.length;
          tally.total += lots.length;
          if (matched(baseline)) {
            lotComparison.productionMatched += lots.length;
            if (!matched(result)) lotComparison.noLongerMatched += lots.length;
            else if (result.code === baseline.code)
              lotComparison.sameIdentityMatched += lots.length;
            else lotComparison.differentIdentityMatched += lots.length;
          } else if (matched(result)) {
            lotComparison.newlyMatched += lots.length;
            if (baseline.lotStatus === 'conflict')
              lotComparison.productionConflictToMatch += lots.length;
          }
        }
      } else {
        const result = row.strategies[key];
        const baseline = row.strategies.B;
        tally[result.status]++;
        tally.total++;
        if (established(result) && !established(baseline))
          delta.newlyResolved.push(row.gtin);
        if (!established(result) && established(baseline))
          delta.lostResolution.push(row.gtin);
        if (
          established(result) &&
          established(baseline) &&
          result.code !== baseline.code
        )
          delta.differentIdentity.push(row.gtin);
        if (result.agent !== baseline.agent) delta.agentChanged.push(row.gtin);
      }
    }
    counts[key] = tally;
    if (key !== 'F') changes[key] = delta;
  }
  const enrichment = summarizeEnrichment(rows, candidates, indexes);
  const ambiguousLots = summarizeAmbiguousLots(
    rows,
    indexes,
    effectiveIndexes,
    api,
    date
  );
  // Property values and counts retain the observations used by the audit.
  // Omit the original FHIR records from the derived artifact.
  for (const row of rows) {
    row.rawRecordCount = row.records.length;
    delete row.records;
  }
  return {
    ...catalogue,
    algorithmVersion: '1.0',
    status,
    limitations,
    counts,
    changes,
    enrichment,
    lotComparison,
    ambiguousLots
  };
}

export function formatPresentations(report, escape) {
  const p = report.presentations;
  const c = p.coverage;
  const lines = [
    '### Experimental GTIN presentation resolution',
    '',
    `Algorithm ${p.algorithmVersion} · ${p.status}. Catalogue and commit are identified above.`,
    ''
  ];
  if (p.limitations.length)
    lines.push(
      ...p.limitations.slice(0, 8).map((issue) => '- ' + escape(issue)),
      ''
    );
  if (!c)
    return [...lines, 'Presentation coverage could not be evaluated.'].join(
      '\n'
    );
  if (!c.rawGtins)
    return [...lines, 'No GTIN records available for comparison.'].join('\n');
  const unsupportedFields = p.experimentIntegrity.unsupportedGs1Fields;
  if (unsupportedFields.length)
    lines.push(
      `GS1 properties outside the experiment's schema include ${unsupportedFields.map(escape).join(', ')}.`,
      ''
    );
  const multiplicity = (counts) =>
    [counts.zero, counts.one, counts.multiple].join(' / ');
  lines.push(
    `${c.rawGtins} raw GTIN records, ${c.distinctGtins} distinct identifiers, ${c.validGtins} valid and ${c.invalidGtins} invalid. Zero / one / multiple DINs: ${multiplicity(c.gtinDinCounts)}. Zero / one / multiple candidate concepts: ${multiplicity(c.gtinCandidateCounts)}.`,
    '',
    `Candidate concept status: ${Object.entries(c.gtinCandidateStatuses)
      .map(([k, n]) => escape(k) + ' ' + n)
      .join(', ')}. Package levels: ${Object.entries(c.packageLevels)
      .map(([k, n]) => escape(k) + ' ' + n)
      .join(', ')}.`,
    '',
    '| GS1 field | Usable | Missing | Repeated | Conflicting |',
    '|---|---:|---:|---:|---:|',
    ...Object.entries(c.fieldCoverage).map(
      ([k, v]) =>
        `| ${escape(k)} | ${v.usable} | ${v.missing} | ${v.repeated} | ${v.conflicting} |`
    ),
    '',
    '| Strategy | Resolved | Equivalent | Ambiguous | Conflicting / review | Unidentified | Unavailable |',
    '|---|---:|---:|---:|---:|---:|---:|',
    ...Object.entries(strategies).map(([key, label]) => {
      if (key === 'F' && !p.lotComparison.assessable)
        return `| ${key} · ${label} | — | — | — | — | — | Production index unavailable |`;
      const t = p.counts[key];
      return `| ${key} · ${label} | ${t.resolved} | ${t.equivalent} | ${t.ambiguous} | ${t.review} | ${t.unidentified} | ${t.unavailable} |`;
    }),
    '',
    `A–E count ${c.distinctGtins} distinct GTINs. Equivalent is a common clinical identity with multiple exact concepts.`,
    ''
  );
  if (p.lotComparison.assessable) {
    const f = p.lotComparison;
    lines.push(
      `F tests ${p.counts.F.total} hypothetical GTIN and lot pairings generated from catalogue DINs or tradename links. Production matched ${f.productionMatched} of these batches with a resolved or equivalent identity. F kept ${f.sameIdentityMatched} of those matches with the same identity, changed the identity for ${f.differentIdentityMatched}, and dropped ${f.noLongerMatched}. F matched ${f.newlyMatched} additional pairings using official catalogue evidence, including ${f.productionConflictToMatch} that production flagged as lot conflicts.`,
      ''
    );
  }
  lines.push(
    '#### Shared DINs and changes from production',
    '',
    ...p.rows
      .filter((row) => row.codes.length > 1)
      .slice(0, 20)
      .map(
        (row) =>
          `- ${escape(row.gtin)} · DIN ${row.dins.map(escape).join(', ')} · ${row.codes.map(escape).join(', ')} · ${escape(row.properties.shortDescriptionEnglish.join(' / '))} · E: ${row.strategies.E.status} ${escape(row.strategies.E.code || '')} (${escape(row.strategies.E.reason)}).`
      ),
    ''
  );
  if (p.lotComparison.assessable) {
    lines.push(
      `Compared with production, E established ${p.changes.E.newlyResolved.length} additional identities, lost ${p.changes.E.lostResolution.length}, selected ${p.changes.E.differentIdentity.length} different identities and changed ${p.changes.E.agentChanged.length} Agent decisions. Per-GTIN comparisons and evidence are in JSON.`,
      ''
    );
  }
  lines.push(
    '#### Attribute extraction and source discrepancies',
    '',
    '| Attribute | GS1 evidence / all GTINs (%) | GS1 extracted | GS1 additional | Combined extracted | Ambiguous / unsupported cues | Structured agree / compared | Designation agree / compared |',
    '|---|---:|---:|---:|---:|---:|---:|---:|'
  );
  const e = p.enrichment;
  for (const a of e.attributes) {
    const additional = e.assessable ? a.gs1Additional : '—';
    lines.push(
      `| ${escape(a.attribute)} | ${a.gs1Evidence}/${a.total} (${((100 * a.gs1Evidence) / a.total).toFixed(1)}%) | ${a.gs1Extracted} | ${additional} | ${a.extracted} | ${a.ambiguous} / ${a.unsupported} | ${a.agree}/${a.agree + a.disagree} | ${a.designationAgree}/${a.designationAgree + a.designationDisagree} |`
    );
  }
  lines.push(
    '',
    'Counts use distinct GTINs. A comparison requires comparable values on both sides. The JSON includes missing, ambiguous and unsupported evidence, source values and candidate concepts.'
  );
  if (e.assessable) {
    const baselineIdentities = p.counts.B.resolved + p.counts.B.equivalent;
    lines.push(
      '',
      `Additional means the production index lacks the attribute. Of ${baselineIdentities} GTINs with an established production identity, ${e.gs1EnrichedGtins.length} retained that identity and offered at least one additional GS1 attribute. The combined GS1 and NVC evidence yielded ${e.enrichedGtins.length} such GTINs.`
    );
  } else {
    lines.push(
      '',
      'The production index was unavailable for measuring additional metadata.'
    );
  }
  const qualified = e.conflicts.filter(({ comparison }) =>
    comparison.startsWith('qualified-')
  );
  if (qualified.length) {
    lines.push(
      '',
      `The JSON records ${qualified.length} qualified discrepancies where the evidence has different scope or meaning.`
    );
    const amount = qualified.find(
      ({ comparison }) =>
        comparison === 'qualified-labelled-amount-to-ratio-numerator'
    );
    if (amount) {
      const size = amount.gs1.find(({ attribute }) => attribute === 'size');
      const { value, raw } = amount.gs1.find(
        ({ attribute }) => attribute === 'quantity'
      );
      const ratio = amount.nvc[0].value;
      const numerator = ratio.split('/')[0];
      const other = p.rows.find(
        ({ gtin, codes, evidence }) =>
          gtin !== amount.gtin &&
          codes.length === 1 &&
          codes[0] === amount.code &&
          evidence.some(
            (item) => item.attribute === 'quantity' && item.value === numerator
          )
      );
      lines.push(
        `- GTIN ${escape(amount.gtin)}. The GS1 short description “${escape(raw)}” lists ${escape(value)}, and GS1 size and unit fields list ${escape(size.value)}. The linked NVC designation lists ${escape(ratio)}.${
          other
            ? ` GTIN ${escape(other.gtin)} links to the same NVC concept and lists ${escape(numerator)} in its GS1 description.`
            : ''
        } The GS1 package size and NVC strength reference volume have separate meanings.`
      );
    }
  }
  lines.push('', '#### Ambiguous lots', '');
  if (p.ambiguousLots) {
    const n = p.ambiguousLots.counts;
    lines.push(
      `Production returned ${n.productionAmbiguous} ambiguous lot-only results out of ${report.counts.indexedLots} indexed lots, including ${n.productionBatchAmbiguous} ambiguous batches. Using the official catalogue alone adds ${n.correctionSuppressesAmbiguity} lots. Of these ${n.total} lots, ${n.withDinOnlyResolution} have a match using DIN and lot alone, and ${n.withoutResolvedPair} lack a resolving pairing after excluding conflicts with verified lot corrections. Using the official catalogue alone, the lot-only expiry result is in date for ${n.inDate}, expired for ${n.expired} and unknown for ${n.expiryUnknown}.`,
      '',
      `Descriptions distinguish ${n.descriptionGainPairs} hypothetical pairings beyond DIN and lot alone across ${n.withDescriptionGain} distinct lots (${n.descriptionGainInDate} in date), ${n.descriptionGainGtins} GTINs and ${n.descriptionGainDins} DINs. Production already matches ${n.descriptionGainAlreadyResolvedPairs} of those pairings to the same identity with the reviewed overlay. The experiment adds a match over production for ${n.withProductionGain} of these ${n.total} lots after excluding conflicts with verified corrections. ${n.withCorrectionConflict} lots have a hypothetical pairing that conflicts with a verified lot correction. Applying a hypothetical result requires observing the actual package.`
    );
  } else lines.push('Lot compatibility could not be assessed.');
  lines.push(
    '',
    'The overlay review below compares each reviewed mapping with official and experimental evidence. Package evidence can support presentation selection only when the package is known. Agent decisions describe mapping behavior. Independent package verification and observed Panorama picklists are separate evidence.'
  );
  return lines.join('\n');
}
