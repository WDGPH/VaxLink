export function makeScanEvent({
  rawText,
  source,
  device,
  rawBytesHex = '',
  capturedAt = null
} = {}) {
  return {
    type: 'vaxlink.scan',
    rawText: String(rawText || ''),
    source: source || 'unknown',
    device: device || null,
    rawBytesHex: String(rawBytesHex || ''),
    capturedAt: capturedAt || new Date().toISOString()
  };
}
