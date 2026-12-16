function handleTrayMessage(request, sender, sendResponse) {
  if (
    ['mutateQueue', 'appendQueueRecord'].includes(request.action) &&
    !isPopupMessageSender(sender) &&
    !isChartMessageSender(sender)
  ) {
    sendResponse({
      success: false,
      error: 'Queue changes require the popup or a supported chart'
    });
    return false;
  }

  if (request.action === 'discardRecentScan') {
    const { id, archived } = request;
    if (
      !isPopupMessageSender(sender) ||
      typeof id !== 'string' ||
      !id.trim() ||
      typeof archived !== 'boolean'
    ) {
      sendResponse({ success: false });
      return false;
    }
    return sendAsyncReply(
      sendResponse,
      queueTrayWrite(() => discardRecentScan(id, archived))
    );
  }

  if (request.action === 'checkDoseReview') {
    if (!isChartMessageSender(sender)) {
      sendResponse({ reviewable: false });
      return false;
    }
    findInactiveDoseDocument(MULTIPLE_INJECT_QUEUE_KEY, request.payload).then(
      (dose) => sendResponse({ reviewable: !!dose }),
      () => sendResponse({ reviewable: false })
    );
    return true;
  }

  if (request.action === 'mutateQueue') {
    const popup = isPopupMessageSender(sender);
    const { archiveSource } = request;
    if (
      archiveSource !== undefined &&
      (popup ||
        request.operation !== 'remove_skipped_dose' ||
        !['grid', 'detail'].includes(archiveSource))
    ) {
      sendResponse({ success: false, error: 'Invalid archive source.' });
      return false;
    }
    if (
      [
        'setDoseCount',
        'setDosePinned',
        'reorder',
        'transfer',
        'add_from_history'
      ].includes(request.operation) &&
      !popup
    ) {
      sendResponse({
        success: false,
        error: 'These tray changes require the popup.'
      });
      return false;
    }
    const review = request.operation === 'review_dose';
    if (
      DOSE_RESERVATION_OPERATIONS.includes(request.operation) &&
      popup &&
      !review
    ) {
      sendResponse({
        success: false,
        error: 'Dose reservations require a supported chart.'
      });
      return false;
    }
    const change = (inactiveDose) =>
      mutateQueue(
        request.storageKey,
        request.operation,
        request.payload,
        popup,
        popup ? null : sender,
        inactiveDose,
        archiveSource
      );
    const changed =
      review && !popup
        ? findInactiveDoseDocument(request.storageKey, request.payload).then(
            change
          )
        : change();
    return sendAsyncReply(
      sendResponse,
      changed.then((result) => ({ success: true, ...result }))
    );
  }

  if (request.action === 'appendQueueRecord') {
    const { storageKey, record } = request;
    if (
      ![MULTIPLE_INJECT_QUEUE_KEY, INVENTORY_BATCH_KEY].includes(storageKey) ||
      !record ||
      typeof record !== 'object' ||
      Array.isArray(record) ||
      'grid_pause' in record ||
      'locked_resume_order' in record ||
      'dose_reservations' in record ||
      'unused_dose_release' in record ||
      typeof record.id !== 'string' ||
      !record.id.trim()
    ) {
      sendResponse({ success: false, error: 'Invalid queue append' });
      return false;
    }
    const result = appendQueueRecord(storageKey, record).then((record) => ({
      success: true,
      record
    }));
    return sendAsyncReply(sendResponse, result, 'Queue append failed');
  }
}
