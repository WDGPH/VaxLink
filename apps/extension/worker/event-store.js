// Each retained history orders its own reads, writes and resets. A slow
// session export must leave the local daily counters free to advance.
function createEventStore(key, area) {
  let pending = Promise.resolve();
  return {
    run(work) {
      const result = pending.then(work);
      pending = result.catch(() => {});
      return result;
    },
    async load() {
      return (await area.get(key))[key];
    },
    save(value) {
      return area.set({ [key]: value });
    },
    remove() {
      return area.remove(key);
    }
  };
}
