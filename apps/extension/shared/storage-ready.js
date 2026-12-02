(() => {
  let ready;

  globalThis.withVaxLinkStorage = (action) => {
    const major = Number(
      chrome.runtime.getManifest?.()?.version?.split('.')[0]
    );
    if (!(major >= 2)) return action();

    ready ??= chrome.runtime
      .sendMessage({ action: 'waitForVaxLinkStorage' })
      .then((response) => {
        if (!response?.success)
          throw new Error(response?.error || 'Could not open VaxLink storage');
      })
      .catch((error) => {
        ready = undefined;
        throw error;
      });
    return ready.then(action);
  };
})();
