function validateBundleShape(data) {
  if (
    !data ||
    data.resourceType !== 'Bundle' ||
    data.type !== 'collection' ||
    !Array.isArray(data.entry) ||
    data.entry.length < 2
  )
    return false;
  const isObject = (value) =>
    value && typeof value === 'object' && !Array.isArray(value);
  const validObjectArray = (value) =>
    value === undefined || (Array.isArray(value) && value.every(isObject));
  const optionalText = (value) =>
    value === undefined || typeof value === 'string';
  const validCoding = (coding) =>
    isObject(coding) &&
    optionalText(coding.code) &&
    optionalText(coding.display);
  const validCodeableConcept = (value) =>
    value === undefined ||
    (isObject(value) &&
      optionalText(value.text) &&
      (value.coding === undefined ||
        (Array.isArray(value.coding) && value.coding.every(validCoding))));
  const validConceptField = (item) =>
    validCodeableConcept(item.valueCodeableConcept) &&
    (item.valueCoding === undefined || validCoding(item.valueCoding)) &&
    optionalText(item.valueString) &&
    optionalText(item.valueDateTime);
  if (
    !data.entry.every(
      (entry) =>
        entry &&
        isObject(entry.resource) &&
        typeof entry.resource.resourceType === 'string'
    )
  )
    return false;
  const resources = data.entry.map((entry) => entry.resource);
  const validConcepts = (concepts) =>
    !concepts ||
    (Array.isArray(concepts) &&
      concepts.every(
        (concept) =>
          isObject(concept) &&
          typeof concept.code === 'string' &&
          optionalText(concept.display) &&
          validObjectArray(concept.extension) &&
          validObjectArray(concept.property) &&
          validObjectArray(concept.designation) &&
          (concept.designation || []).every(({ value }) =>
            optionalText(value)
          ) &&
          (concept.extension || []).every(
            (extension) =>
              (extension.url === undefined ||
                typeof extension.url === 'string') &&
              validConceptField(extension)
          ) &&
          (concept.property || []).every(validConceptField)
      ));
  const usedResources = resources.filter(
    (resource) =>
      resource.id === 'Tradename' ||
      resource.id === 'nvc-vaccine-lot-id' ||
      /tradename|lotagentmapping/i.test(
        [resource.id, resource.name, resource.title, resource.url].join(' ')
      )
  );
  if (
    !usedResources.every(
      (resource) =>
        validConcepts(resource.concept) &&
        (!resource.compose?.include ||
          (Array.isArray(resource.compose.include) &&
            resource.compose.include.every(
              (item) => item && validConcepts(item.concept)
            ))) &&
        validConcepts(resource.expansion?.contains)
    )
  )
    return false;
  const gtinResources = resources.filter(
    (resource) =>
      resource.resourceType === 'CodeSystem' && resource.id === 'nvc-gtin'
  );
  if (
    !gtinResources.every(
      ({ concept }) =>
        (concept === undefined || Array.isArray(concept)) &&
        validConcepts(concept) &&
        (concept || []).every(
          (record) =>
            exactNvcGtin(record.code) &&
            (record.property || []).every(
              (property) =>
                (property.code !== 'drugIdentificationNumber' ||
                  exactNvcDin(property.valueCoding?.code)) &&
                (property.code !== 'brand' ||
                  typeof property.valueString === 'string')
            )
        )
    )
  ) {
    return false;
  }
  return (
    resources.some(
      (resource) =>
        resource.resourceType === 'CodeSystem' &&
        resource.id === 'nvc-vaccine-lot-id' &&
        Array.isArray(resource.concept) &&
        resource.concept.some(
          (concept) => typeof concept?.code === 'string' && concept.code
        )
    ) &&
    resources.some(
      (resource) =>
        resource.resourceType === 'ValueSet' &&
        resource.id === 'Tradename' &&
        (resource.compose?.include?.some(
          (item) => Array.isArray(item.concept) && item.concept.length > 0
        ) ||
          resource.expansion?.contains?.length > 0)
    )
  );
}
