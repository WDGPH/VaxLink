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

  const rules = root.VAXLINK_PANORAMA_AGENT_RULES;
  const agents = root.VAXLINK_PANORAMA_AGENT_CODES;

  function directAgent(code) {
    if (typeof code === 'string' && Object.hasOwn(agents, code))
      return agents[code];
  }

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
    // Rule terms are stored in normalized form. Only normalize the scan.
    function matchesTerm(phrase) {
      // Short codes such as "tig" must match a whole word.
      if (phrase.includes(' ') && source.includes(phrase)) return true;
      return phrase
        .split(' ')
        .every((word) =>
          word.length <= 3 ? words.has(word) : source.includes(word)
        );
    }
    function matchesClause({ any, all, notAny }) {
      return (
        (!any || any.some(matchesTerm)) &&
        (!all || all.every(matchesTerm)) &&
        !notAny?.some(matchesTerm)
      );
    }
    const ruleIndexes = [];
    const outputs = [];
    rules.forEach((rule, index) => {
      if (!rule.clauses.some(matchesClause)) return;
      ruleIndexes.push(index);
      outputs.push(...rule.outputs);
    });
    return { ruleIndexes, outputs };
  }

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
    const fromConcept = directAgent(data?.nvc_generic_code);
    if (fromConcept) return { agent: fromConcept };

    // The NVC trivalent generic covers both nasal and injectable formulations.
    if (data?.nvc_generic_code === '7691000087100') {
      const nasal =
        /\bflumist\b/i.test(data.tradename) ||
        /\bintranasal\b/i.test(data.route);
      const injectionRoute =
        /\b(?:intramuscular|intradermal|subcutaneous)\b/i.test(data.route);
      const injectionProduct = root.VAXLINK_TIV_INJECTION_CODES.includes(
        data.nvc_concept_code
      );
      if (nasal && !injectionRoute && !injectionProduct)
        return { agent: 'LAIV' };
      if (!nasal && (injectionRoute || (!data.route && injectionProduct)))
        return { agent: 'Inf (TIV)' };
      return { agent: null, reason: 'formulation' };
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
    rules.flatMap(({ outputs }) =>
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
    directAgent,
    evaluate,
    savedDin,
    normalizeForMatch,
    normalizePanoramaAgentCode,
    extractBracketAgentCode,
    panoramaProductName
  });
})(globalThis);
