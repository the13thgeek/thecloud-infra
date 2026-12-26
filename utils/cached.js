const store = new Map();

function cached(key, ttlMs, load) {
  const hit = store.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.promise;

  const promise = load();
  store.set(key, { at: Date.now(), promise });

  // Don't keep a failure: the next caller should try again
  promise.catch(() => store.delete(key));

  return promise;
}

module.exports = cached;