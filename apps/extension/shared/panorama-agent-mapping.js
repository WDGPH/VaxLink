(function attachPanoramaAgentMapping(root) {
  function normalizeForMatch(value) {
    return String(value || '')
      .toLowerCase()
      .replace(/\(.*?\)/g, ' ')
      .replace(/[:/,_-]/g, ' ')
      .replace(/\broute\b/g, ' ')
      .replace(/\bqualifier\b/g, ' ')
      .replace(/\bvalue\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  const PANORAMA_AGENT_RULES = root.VAXLINK_PANORAMA_AGENT_RULES || [];

  function evaluate(data) {
    const source = normalizeForMatch(
      [
        panoramaProductName(data),
        data?.generic_name,
        data?.tradename,
        data?.disease,
        data?.antigen,
        data?.manufacturer,
        data?.route,
        data?.strength
      ]
        .filter(Boolean)
        .join(' ')
    );
    const words = new Set(source.split(' '));
    function matchesTerm(term) {
      const phrase = normalizeForMatch(term);
      if (!phrase) return false;
      // Short codes such as "tig" must match a whole word.
      if (phrase.includes(' ') && source.includes(phrase)) return true;
      return phrase
        .split(' ')
        .every((word) =>
          word.length <= 3 ? words.has(word) : source.includes(word)
        );
    }
    function matchesClause({ any, all, notAny, notAll }) {
      return (
        (!any || any.some(matchesTerm)) &&
        (!all || all.every(matchesTerm)) &&
        !notAny?.some(matchesTerm) &&
        !notAll?.every(matchesTerm)
      );
    }
    const ruleIndexes = [];
    const outputs = [];
    PANORAMA_AGENT_RULES.forEach((rule, index) => {
      if (!rule.clauses?.some(matchesClause)) return;
      ruleIndexes.push(index);
      outputs.push(...(rule.outputs || []));
    });
    return { ruleIndexes, outputs };
  }

  // NVC generic concepts distinguish formulations even when the picklist labels
  // or strength fields are identical.
  const PANORAMA_AGENT_BY_GENERIC_CODE = new Map([
    ['19371000087102', 'HA'],
    ['9811000087103', 'HA-pediatric'],
    ['871804001', 'HA-Typh-I'],
    ['8771000087109', 'HB'],
    ['9831000087108', 'HB-pediatric'],
    ['8781000087106', 'HB-dialysis'],
    ['24371000087105', 'HAHB'],
    ['9801000087100', 'HAHB-pediatric'],
    ['871806004', 'Hib-HB'],
    ['7731000087108', 'DTaP-HB-IPV-Hib'],
    ['7121000087107', 'Men-C-ACYW-135'],
    ['7101000087101', 'Men-P-ACYW-135'],
    ['56341000087108', 'Zos-Live'],
    ['56011000087109', 'Zos'],
    ['319941000221104', 'BCG vaccine'],
    ['1345036005', 'Chik'],
    ['232871000087103', 'Sma'],
    ['58531000087106', 'RSVAb'],
    ['777050007', 'RSVIg'],
    ['871768005', 'LAIV'],
    ['19401000087100', 'Inf (QIV)'],
    ['21921000087108', 'Inf High Dose (TIV)'],
    ['33381000087107', 'Inf High Dose (QIV)'],
    ['7001000087102', 'H1N1'],
    ['1003499009', 'H5N1'],
    ['1119349007', 'COVID-19 mRNA'],
    ['33581000087104', 'COVID-19 mRNA'],
    ['29061000087103', 'COVID-19 non-replicating vector'],
    ['1162643001', 'COVID-19 recombinant spike protein'],
    ['1157024006', 'COVID-19 whole inactivated virus'],
    ['30141000087107', 'COVID-19 virus-like particle']
  ]);

  function panoramaProductName(data) {
    if (
      (data?.nvc_product_status === 'unavailable' ||
        data?.nvc_product_status === 'unidentified') &&
      data?.name === data?.lot
    )
      return '';
    return data?.name;
  }

  function savedDin(value) {
    return /^\s*(?:DIN\s*[:#-]?\s*)?(\d{8})\s*$/i.exec(value)?.[1];
  }

  // A saved nickname or a DIN by itself cannot verify a formulation.
  function hasOnlyDin(data) {
    const labels = [data?.tradename, data?.generic_name];
    return (
      (data?.din ||
        data?.drug_code ||
        savedDin(data?.name) ||
        labels.some(savedDin)) &&
      !labels.some(
        (label) =>
          String(label || '').trim() &&
          !savedDin(label) &&
          label !== data.lot &&
          label !== data.gtin
      )
    );
  }

  // An exact Agent code limits selection to that Agent. Null means review is
  // needed. Undefined leaves Agent matching to the existing general rules.
  function decide(data) {
    const fromConcept = PANORAMA_AGENT_BY_GENERIC_CODE.get(
      data?.nvc_generic_code
    );
    if (fromConcept) return { agent: fromConcept };

    // The NVC trivalent generic covers both nasal and injectable formulations.
    if (data?.nvc_generic_code === '7691000087100') {
      const nasal =
        /\bflumist\b/i.test(data.tradename) ||
        /\bintranasal\b/i.test(data.route);
      const injected = /\b(?:intramuscular|intradermal|subcutaneous)\b/i.test(
        data.route
      );
      if (nasal === injected) return { agent: null, reason: 'formulation' };
      return { agent: nasal ? 'LAIV' : 'Inf (TIV)' };
    }

    if (hasOnlyDin(data)) return { agent: null, reason: 'formulation' };
    const formulation = classifyHepatitisAgent(data);
    if (formulation === null) return { agent: null, reason: 'formulation' };
    if (formulation !== undefined || data?.nvc_product_status !== 'resolved')
      return { agent: formulation };

    // Use the published Agent abbreviation when it matches a supported Panorama
    // code. Shared abbreviations are handled with more specific evidence above.
    const bracket = extractBracketAgentCode(data.generic_name);
    if (
      bracket &&
      !['ha', 'hb', 'hahb', 'inf', 'covid 19', 'rsvab'].includes(bracket)
    ) {
      const mapped = PANORAMA_AGENTS_BY_CODE.get(bracket);
      if (mapped) return { agent: mapped };
    }

    // A sole established rule can identify a lot from an older catalogue with
    // missing generic evidence. Product-only results require explicit evidence.
    if (
      !data.nvc_generic_code &&
      (data.nvc_product_source === 'lot' ||
        data.nvc_product_source === 'lot_correction')
    ) {
      const agents = [...new Set(evaluate(data).outputs)];
      if (agents.length === 1) return { agent: agents[0] };
      if (agents.length > 1) return { agent: null, reason: 'formulation' };
    }
    return { agent: null, reason: 'missing' };
  }

  const PANORAMA_AGENTS_BY_CODE = new Map(
    PANORAMA_AGENT_RULES.flatMap(({ outputs }) =>
      outputs.map((agent) => [normalizePanoramaAgentCode(agent), agent])
    )
  );

  function classifyHepatitisAgent(data) {
    const labelledFormulation = normalizeForMatch(
      [
        data?.tradename,
        data?.generic_name,
        panoramaProductName(data),
        data?.disease
      ]
        .filter(Boolean)
        .join(' ')
    )
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '');
    const antigen = normalizeForMatch(data?.antigen);
    const text = labelledFormulation + ' ' + antigen;
    const hepatitisA = /\bhepatitis a\b/.test(text);
    const hepatitisB = /\bhepatitis b\b/.test(text);
    const hib = /\b(?:hib|haemophilus influenzae type b)\b/.test(text);
    const pediatric = /\b(?:pa?ediatric|pediatrique|junior)\b/.test(
      labelledFormulation
    );
    const adult = /\b(?:adult|regular strength)\b/.test(labelledFormulation);
    const dialysis = /\bdialysis\b/.test(labelledFormulation);

    if (
      /\b(?:vaxelis|infanrix hexa|hexaxim)\b/.test(text) ||
      (hepatitisB &&
        hib &&
        /\b(?:dtap|acellular pertussis)\b/.test(text) &&
        /\b(?:ipv|poliomyelitis|polio)\b/.test(text))
    )
      return 'DTaP-HB-IPV-Hib';

    // Other pertussis-containing combinations use their existing ordered rules.
    if (/\b(?:pertussis|dtap|dtwp|dpt|diphtheria|pediarix)\b/.test(text))
      return undefined;

    if (/\b(?:hepatitis b immune globulin|hbig)\b/.test(text)) return 'HBIg';
    if (
      /\bcomvax\b/.test(text) ||
      (hib && (hepatitisB || /\bhib hb\b/.test(text)))
    )
      return 'Hib-HB';
    if (/\bvivaxim\b/.test(text) || (hepatitisA && /\btyphoid\b/.test(text)))
      return 'HA-Typh-I';

    const combined =
      /\b(?:twinrix|hepatitis a and b)\b/.test(text) ||
      (hepatitisA && hepatitisB);
    const standaloneA = hepatitisA || /\b(?:vaqta|havrix|avaxim)\b/.test(text);
    const standaloneB =
      hepatitisB || /\b(?:recombivax|engerix|heplisav)\b/.test(text);
    if (!combined && !standaloneA && !standaloneB) return undefined;
    if ((adult && (pediatric || dialysis)) || (pediatric && dialysis))
      return null;
    if (combined) return pediatric ? 'HAHB-pediatric' : adult ? 'HAHB' : null;
    if (standaloneA) return pediatric ? 'HA-pediatric' : adult ? 'HA' : null;
    if (pediatric) return 'HB-pediatric';
    if (dialysis) return 'HB-dialysis';
    if (adult || /\bheplisav\b/.test(text)) return 'HB';
    return null;
  }

  function normalizePanoramaAgentCode(text) {
    // Parentheses carry the formulation in Panorama codes such as Inf (TIV).
    return normalizeForMatch(String(text || '').replace(/[()]/g, ' '));
  }

  function extractBracketAgentCode(optionText) {
    const m = String(optionText || '').match(/^\s*\[([^\]]+)\]/);
    if (!m) return '';
    return normalizePanoramaAgentCode(m[1]);
  }

  root.VaxLinkPanoramaAgentMapping = Object.freeze({
    decide,
    evaluate,
    savedDin,
    normalizeForMatch,
    normalizePanoramaAgentCode,
    extractBracketAgentCode,
    panoramaProductName
  });
})(globalThis);
