export function unidentifiedProductNotice(count = 1, total = 1) {
  const message =
    total === 1
      ? 'Product not identified. Check the package.'
      : `Product not identified for ${count} of ${total} saved scans. Check the packaging.`;
  return `<span data-product-scan-notice>${message}</span>`;
}

// A refreshed connection or tab count can report the same condition several
// times. Keep it quiet after dismissal until the condition actually changes.
export function bindPopupNotices() {
  for (const message of document.querySelectorAll('[data-popup-notice]')) {
    const host = document.createElement('div');
    host.className = 'dismissible-notice';
    message.before(host);
    const close = document.createElement('button');
    close.className = 'notice-close';
    close.type = 'button';
    close.textContent = '×';
    close.setAttribute('aria-label', 'Dismiss notification');
    host.append(message, close);
    let dismissed = '';
    const update = () => {
      const text = message.textContent.trim();
      const present =
        text && !message.hidden && message.style.display !== 'none';
      if (!present || dismissed !== text) dismissed = '';
      host.hidden = !present || dismissed === text;
      // The scanner's normal identity is a setting value, not a notification.
      close.hidden =
        message.id === 'connectionStatus' &&
        !message.matches('.warning, .error');
    };
    close.addEventListener('click', () => {
      if (message.dataset.popupNotice === 'condition')
        dismissed = message.textContent.trim();
      else message.replaceChildren();
      host.hidden = true;
    });
    new MutationObserver(update).observe(message, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['hidden', 'style', 'class']
    });
    update();
  }
}

export function clearPopupReceipt() {
  const output = document.getElementById('output');
  if (
    output?.matches('.info, .success') ||
    output?.querySelector('[data-product-scan-notice]')
  )
    output.replaceChildren();
}
