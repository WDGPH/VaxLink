import { markdownText, sha256 } from './nvc-agent-audit.js';

const lotSystemId = 'nvc-vaccine-lot-id';
const releaseVersionPattern = /^\d+(?:\.\d+)+$/;
const digestPattern = /^[a-f0-9]{64}$/;
const resourcePath =
  /^(Bundle\.entry\[\]\.resource\[([^/\]]+)\/([^\]]+)\])(.*)$/;
const isText = (value) => typeof value === 'string' && value.trim() !== '';

function canonical(value, key) {
  if (Array.isArray(value)) {
    const items = value.map((item) => canonical(item));
    // FHIR concept properties and extensions identify their meaning by code or URL.
    if (['property', 'extension', 'modifierExtension'].includes(key)) {
      return items
        .map((item) => JSON.stringify(item))
        .sort()
        .map((item) => JSON.parse(item));
    }
    return items;
  }
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical(value[key], key)])
  );
}

function snapshotStructure(bundle) {
  const paths = new Map();
  function visit(value, path, key, declaredType) {
    const type =
      declaredType ||
      (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value);
    if (!paths.has(path)) paths.set(path, new Set());
    paths.get(path).add(type);
    if (Array.isArray(value)) {
      for (const item of value) {
        const property = key === 'property' && isText(item?.code);
        const extension =
          ['extension', 'modifierExtension'].includes(key) && isText(item?.url);
        const selector = property ? item.code : extension ? item.url : '';
        visit(
          item,
          `${path}[${selector}]`,
          '',
          property && isText(item.type) ? item.type : undefined
        );
      }
    } else if (value !== null && typeof value === 'object') {
      for (const [field, child] of Object.entries(value)) {
        const resource =
          path === 'Bundle.entry[]' && field === 'resource'
            ? `[${child.resourceType}/${child.id}]`
            : '';
        visit(child, `${path}.${field}${resource}`, field);
      }
    }
  }
  visit(bundle, 'Bundle');
  return [...paths.keys()]
    .sort()
    .map((path) => [path, [...paths.get(path)].sort()]);
}

export function snapshotNvcRelease(bundle) {
  if (bundle?.resourceType !== 'Bundle' || !Array.isArray(bundle.entry)) {
    throw new Error('Expected an NVC FHIR Bundle');
  }
  const resources = new Set();
  let lotSystem;
  for (const entry of bundle.entry) {
    const resource = entry?.resource;
    if (!isText(resource?.resourceType) || !isText(resource.id)) {
      throw new Error('Expected resourceType and id on each NVC resource');
    }
    const key = `${resource.resourceType}/${resource.id}`;
    if (resources.has(key)) throw new Error(`Duplicate NVC resource ${key}`);
    resources.add(key);
    if (key === `CodeSystem/${lotSystemId}`) lotSystem = resource;
  }
  if (
    !Array.isArray(lotSystem?.concept) ||
    !lotSystem.concept.length ||
    !isText(lotSystem.version) ||
    !releaseVersionPattern.test(lotSystem.version)
  ) {
    throw new Error('Expected a versioned NVC lot CodeSystem with concepts');
  }
  const lots = new Map();
  for (const concept of lotSystem.concept) {
    const code = concept?.code;
    if (!isText(code)) throw new Error('Missing NVC lot concept.code');
    if (lots.has(code))
      throw new Error(`Duplicate NVC lot concept.code ${code}`);
    const expiry = (concept.property || [])
      .filter(
        ({ code, valueDateTime }) =>
          code === 'expiryDate' && isText(valueDateTime)
      )
      .map(({ valueDateTime }) => valueDateTime);
    lots.set(code, {
      code,
      digest: sha256(canonical(concept)),
      expiry: [...new Set(expiry)].sort()
    });
  }
  return {
    schemaVersion: 1,
    releaseVersion: lotSystem.version,
    lots: [...lots.keys()].sort().map((code) => lots.get(code)),
    structure: snapshotStructure(bundle)
  };
}

export function validateNvcReleaseSnapshot(snapshot) {
  const { schemaVersion, releaseVersion, lots, structure } = snapshot || {};
  if (
    schemaVersion !== 1 ||
    !isText(releaseVersion) ||
    !releaseVersionPattern.test(releaseVersion) ||
    !Array.isArray(lots) ||
    !lots.length ||
    !Array.isArray(structure) ||
    !structure.length ||
    lots.some(
      (lot) =>
        !isText(lot?.code) ||
        !isText(lot.digest) ||
        !digestPattern.test(lot.digest) ||
        !Array.isArray(lot.expiry) ||
        !lot.expiry.every(isText)
    ) ||
    new Set(lots.map(({ code }) => code)).size !== lots.length ||
    structure.some(
      (row) =>
        !Array.isArray(row) ||
        row.length !== 2 ||
        !isText(row[0]) ||
        !Array.isArray(row[1]) ||
        !row[1].length ||
        !row[1].every(isText)
    ) ||
    new Map(structure).size !== structure.length
  ) {
    throw new Error('Invalid NVC release snapshot');
  }
  return snapshot;
}

export function compareNvcReleases(previous, current) {
  validateNvcReleaseSnapshot(previous);
  validateNvcReleaseSnapshot(current);
  const previousLots = new Map(previous.lots.map((lot) => [lot.code, lot]));
  const currentCodes = new Set(current.lots.map(({ code }) => code));
  const counts = {
    added: 0,
    removed: previous.lots.filter(({ code }) => !currentCodes.has(code)).length,
    revised: 0
  };
  const expiryRevisions = [];
  for (const lot of current.lots) {
    const before = previousLots.get(lot.code);
    if (!before) {
      counts.added++;
    } else if (before.digest !== lot.digest) {
      counts.revised++;
      if (JSON.stringify(before.expiry) !== JSON.stringify(lot.expiry)) {
        expiryRevisions.push({
          code: lot.code,
          before: before.expiry,
          after: lot.expiry
        });
      }
    }
  }
  const oldStructure = new Map(previous.structure);
  const newStructure = new Map(current.structure);
  const paths = new Set([...oldStructure.keys(), ...newStructure.keys()]);
  const structureChanges = [...paths].sort().flatMap((path) => {
    const before = oldStructure.get(path) || [];
    const after = newStructure.get(path) || [];
    return JSON.stringify(before) === JSON.stringify(after)
      ? []
      : [{ path, before, after }];
  });
  return {
    previousVersion: previous.releaseVersion,
    currentVersion: current.releaseVersion,
    counts,
    expiryRevisions,
    structureChanges
  };
}

function structureLines(changes) {
  const changedResources = new Set();
  const groups = new Map();
  for (const { path, before, after } of changes) {
    const resource = resourcePath.exec(path);
    if (resource && !resource[4] && (!before.length || !after.length)) {
      changedResources.add(path);
    }
  }
  for (const { path, before, after } of changes) {
    const [, root, type, id, suffix] = resourcePath.exec(path) || [];
    if (
      suffix &&
      changedResources.has(root) &&
      !/^(?:\.property\[[^\]]+\]|.*\.(?:extension|modifierExtension)\[[^\]]+\]\.value\w+)$/.test(
        suffix
      )
    )
      continue;
    const field = suffix ? suffix.slice(1) : path;
    const key = JSON.stringify([field, suffix && type, before, after]);
    if (!groups.has(key))
      groups.set(key, { field, type, before, after, ids: [] });
    if (suffix) groups.get(key).ids.push(id);
  }
  const describe = (types) => types.map(markdownText).join(' or ');
  return [...groups.values()].map(({ field, type, before, after, ids }) => {
    const label = markdownText(
      field.replaceAll(
        'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/',
        ''
      )
    );
    const scope = ids.length
      ? ` in ${type} ${ids.map(markdownText).join(', ')}`
      : '';
    if (!before.length) return `- Added ${label} (${describe(after)})${scope}`;
    if (!after.length)
      return `- Removed ${label} (${describe(before)})${scope}`;
    return `- Changed ${label} from ${describe(before)} to ${describe(after)}${scope}`;
  });
}

export function formatNvcReleaseChanges(delta) {
  const {
    previousVersion,
    currentVersion,
    counts,
    expiryRevisions,
    structureChanges
  } = delta;
  const expiry = (values) =>
    values.length ? values.map(markdownText).join(', ') : 'not provided';
  return [
    '## NVC release changes',
    '',
    `Compared the previous observed NVC release ${markdownText(previousVersion)} with ${markdownText(currentVersion)} by lot concept code.`,
    '',
    `${counts.added} added, ${counts.removed} removed, and ${counts.revised} revised lot concepts.`,
    '',
    '### Current expiry date revisions',
    '',
    ...(expiryRevisions.length
      ? expiryRevisions.map(
          ({ code, before, after }) =>
            `- ${markdownText(code)} · ${expiry(before)} → ${expiry(after)}`
        )
      : ['None.']),
    '',
    '### Observed FHIR structure changes',
    '',
    ...(structureChanges.length ? structureLines(structureChanges) : ['None.']),
    ''
  ].join('\n');
}
