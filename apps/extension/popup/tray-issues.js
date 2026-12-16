import '../shared/nvc-lot-report.js';
import '../panorama-agent-rules.js';
import '../shared/panorama-agent-codes.js';
import '../shared/panorama-agent-mapping.js';
import { escapeHtml } from '../popup-ui.js';

const attentionIcon =
  '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M10.25 3.75a2 2 0 0 1 3.5 0l8 14.5a2 2 0 0 1-1.75 3h-16a2 2 0 0 1-1.75-3z"/><path stroke="white" stroke-width="2" stroke-linecap="round" d="M12 8v5m0 3.5v.25"/></svg>';

export function trayIssue(row, index, immunization) {
  const report = globalThis.VaxLinkNvcLotReport;
  // Dismissing a scan notification still lets staff request a draft later.
  const data = row.catalogue_notice_dismissed
    ? { ...row, catalogue_notice_dismissed: false }
    : row;
  const barcode =
    (immunization || data.nvc_product_status === 'unidentified') &&
    globalThis.VaxLinkGS1Parser.readBarcodeInput(data.raw_barcode);
  const drafts = [
    ['Report product', report.makeProductSupportDraft(data, barcode)],
    ['Report lot', report.makeDraft(data)],
    [
      'Report Agent mapping',
      immunization && report.makeAgentMappingDraft(data, barcode)
    ]
  ].filter(([, url]) => url);
  const issue =
    globalThis.VaxLinkScanData.productUseIssue(data) ||
    (report.showCatalogueMiss(data) && report.catalogueMissLabel(data)) ||
    (drafts.length && 'Agent mapping needs review.') ||
    (data.lookup_error_category !== 'not_found' && data.lookup_error);
  if (!issue) return { attention: '', drafts };
  const label = escapeHtml(issue);
  if (!drafts.length)
    return {
      attention: `<span class="tray-attention" role="img" tabindex="0" title="${label}" aria-label="${label}">${attentionIcon}</span>`,
      drafts
    };

  const item =
    [
      ...new Set(
        [data.tradename || data.generic_name, data.lot || data.gtin].filter(
          Boolean
        )
      )
    ].join(', ') || `Scan ${index + 1}`;
  return {
    drafts,
    attention: `<button type="button" class="tray-tool tray-attention" data-tray-issue="${index}" title="${label}" aria-label="${label} Show reporting options for ${escapeHtml(item)}">${attentionIcon}</button>`
  };
}
