const activeScannerDeliveries = new Map();

function updateScannerDelivery(
  delivery,
  reviewState,
  missingCatalogueVersion,
  vaccine
) {
  const lookup = globalThis.VaxLinkScanData.scannerLookupSnapshot(vaccine);
  const hasLookup = Object.keys(lookup).length > 0;
  const hasCatalogueMiss =
    missingCatalogueVersion === null ||
    typeof missingCatalogueVersion === 'string';
  const version =
    typeof missingCatalogueVersion === 'string' &&
    missingCatalogueVersion.length <= 32 &&
    /^\d+(?:\.\d+)*$/.test(missingCatalogueVersion)
      ? missingCatalogueVersion
      : null;
  return mutatePendingInbox(async () => {
    const rows = [...(await getHeldScannerScans())];
    const index = rows.findIndex(
      (row) =>
        row.captureId === delivery.captureId &&
        row.intendedTabId === delivery.intendedTabId &&
        row.contextToken === delivery.contextToken
    );
    if (index < 0) return false;
    if (rows[index].reviewState !== 'checking_chart') {
      // Focus can change before the chart replies. Keep the reason already
      // saved for review and attach only the result of this scan's lookup.
      if (
        (hasCatalogueMiss &&
          !Object.hasOwn(rows[index], 'missing_catalogue_version')) ||
        (hasLookup && !rows[index].vaccine)
      ) {
        rows[index] = {
          ...rows[index],
          ...(hasCatalogueMiss && { missing_catalogue_version: version }),
          ...(hasLookup && { vaccine: lookup })
        };
        await setStorage({ [PENDING_SCAN_INBOX_KEY]: rows });
      }
      return false;
    }
    if (reviewState === 'verified' || reviewState === 'checking_chart') {
      const snapshot = observeScannerChartRoute();
      const current = await snapshot;
      if (
        snapshot !== scannerChartRoute ||
        !sameScannerChartRoute(delivery.scannerRoute, current)
      )
        return false;
    }
    const rawText = rows[index].rawText;
    if (reviewState === 'verified') {
      rows.splice(index, 1);
    } else {
      const { acknowledgedDelivery, ...scan } = rows[index];
      rows[index] = { ...scan, reviewState };
      if (hasLookup) rows[index].vaccine = lookup;
      if (hasCatalogueMiss) rows[index].missing_catalogue_version = version;
      if (reviewState === 'checking_chart') {
        rows[index].acknowledgedDelivery = {
          documentId: delivery.documentId,
          scannerRoute: delivery.scannerRoute
        };
      }
    }
    await setStorage({ [PENDING_SCAN_INBOX_KEY]: rows });
    return reviewState === 'verified' ? { rawText } : true;
  });
}

function readAcknowledgedScannerDelivery(captureId) {
  return mutatePendingInbox(async () => {
    const row = (await getHeldScannerScans()).find(
      (scan) =>
        scan?.captureId === captureId && scan.reviewState === 'checking_chart'
    );
    const receipt = row?.acknowledgedDelivery;
    if (
      typeof receipt?.documentId !== 'string' ||
      !receipt.documentId ||
      !isScannerChartRoute(receipt.scannerRoute) ||
      !Number.isFinite(receipt.scannerRoute.startBy)
    )
      return null;
    return {
      captureId,
      intendedTabId: row.intendedTabId,
      contextToken: row.contextToken,
      documentId: receipt.documentId,
      scannerRoute: receipt.scannerRoute
    };
  });
}

function scannerDeliveryReviewState(reason) {
  if (reason === 'route_changed') return 'inactive_chart';
  if (reason === 'route_unavailable') return 'check_chart';
  return reason;
}

async function checkScannerDelivery(request, sender) {
  if (
    typeof request.captureId !== 'string' ||
    !request.captureId ||
    typeof request.contextToken !== 'string' ||
    !request.contextToken ||
    !isScannerChartRoute(request.scannerRoute) ||
    !Number.isFinite(request.scannerRoute.startBy) ||
    typeof sender.documentId !== 'string' ||
    !sender.documentId
  )
    return { success: false };
  const snapshot = observeScannerChartRoute();
  const active = activeScannerDeliveries.get(request.captureId);
  const route = await getActiveScannerChartRoute(
    sender.tab.id,
    request.scannerRoute
  );
  // Read after the browser check so a discard during that check takes effect.
  const delivery = active
    ? activeScannerDeliveries.get(request.captureId)
    : await readAcknowledgedScannerDelivery(request.captureId);
  if (!delivery || (active && delivery !== active))
    return { success: false, reason: 'delivery_unavailable' };
  if (
    delivery.intendedTabId !== sender.tab.id ||
    delivery.contextToken !== request.contextToken ||
    !sameScannerChartRoute(request.scannerRoute, delivery.scannerRoute) ||
    delivery.scannerRoute.startBy !== request.scannerRoute.startBy
  )
    return { success: false };
  if (delivery.documentId && delivery.documentId !== sender.documentId)
    return { success: false, reason: 'document_changed' };
  if (!route.success || snapshot !== scannerChartRoute) {
    const reason = route.reason || 'route_changed';
    if (active) activeScannerDeliveries.delete(request.captureId);
    await updateScannerDelivery(
      delivery,
      scannerDeliveryReviewState(reason)
    ).catch(() => {});
    return { success: false, reason };
  }
  delivery.documentId = sender.documentId;
  return { success: true, delivery };
}

async function verifyScannerChartFields(request, sender) {
  const delivery = activeScannerDeliveries.get(request.captureId);
  // Verification can arrive before the original tab response reaches the worker.
  if (delivery) {
    await delivery.reply;
    if (!delivery.acknowledged) return false;
  }
  const check = await checkScannerDelivery(request, sender);
  if (!check.success || (delivery && check.delivery !== delivery)) return false;
  activeScannerDeliveries.delete(request.captureId);
  const update = () =>
    updateScannerDelivery(
      check.delivery,
      request.verified ? 'verified' : 'check_chart'
    );
  if (!request.verified || !request.vaccine) return Boolean(await update());
  // Removing the held scan and remembering its lot must stay on the same
  // side of a clear, or its lot could reappear after the inbox is cleared.
  return queueTrayWrite(async () => {
    const saved = await update();
    if (saved)
      await rememberVerifiedChartLot({
        ...request.vaccine,
        raw_barcode: saved.rawText
      }).catch(() => {});
    return Boolean(saved);
  });
}

function handleChartDeliveryMessage(request, sender, sendResponse) {
  if (
    request.action === 'checkScannerChart' ||
    request.action === 'verifyScannerChartFields'
  ) {
    if (!isChartMessageSender(sender)) {
      sendResponse({ success: false });
      return false;
    }
    if (request.action === 'verifyScannerChartFields') {
      if (typeof request.verified !== 'boolean') {
        sendResponse({ success: false });
        return false;
      }
      verifyScannerChartFields(request, sender).then(
        (success) => sendResponse({ success }),
        () => sendResponse({ success: false })
      );
    } else {
      const check =
        request.captureId !== undefined
          ? checkScannerDelivery(request, sender).then(
              ({ success, reason }) => ({
                success,
                reason
              })
            )
          : getActiveScannerChartRoute(sender.tab.id, request.scannerRoute);
      check.then(
        (result) => sendResponse({ ...result, skippedDoseArchiveVersion: 1 }),
        () => sendResponse({ success: false, skippedDoseArchiveVersion: 1 })
      );
    }
    return true;
  }
}
