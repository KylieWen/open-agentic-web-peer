const TRIP_STORAGE_KEY = "open-agentic-web:static-trips:v1";
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,100}$/;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clone(value) {
  return structuredClone(value);
}

function assertSignal(signal) {
  if (signal?.aborted) throw new Error("Action was aborted.");
}

function validateCatalog(catalog) {
  if (!isObject(catalog) || !isObject(catalog.cities) || typeof catalog.data_status !== "string" || typeof catalog.notice !== "string") {
    throw new Error("Static catalog is invalid.");
  }
  for (const venues of Object.values(catalog.cities)) {
    if (!Array.isArray(venues)) throw new Error("Static catalog is invalid.");
  }
  return catalog;
}

function readTripStore(storage) {
  let raw;
  try {
    raw = storage.getItem(TRIP_STORAGE_KEY);
  } catch {
    throw new Error("Local trip storage is unavailable.");
  }
  if (raw === null) return Object.create(null);
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw new Error("Stored trip data is invalid; refusing to overwrite it."); }
  if (!isObject(parsed)) throw new Error("Stored trip data is invalid; refusing to overwrite it.");
  const store = Object.assign(Object.create(null), parsed);
  for (const [key, entry] of Object.entries(store)) {
    if (!IDEMPOTENCY_KEY.test(key) || !isObject(entry) || typeof entry.fingerprint !== "string" || !isObject(entry.receipt) || entry.receipt.request_id !== key) {
      throw new Error("Stored trip data is invalid; refusing to overwrite it.");
    }
  }
  return store;
}

export function createStaticActions({
  catalogUrl,
  callerOrigin,
  fetchImpl = globalThis.fetch,
  storage = globalThis.localStorage
} = {}) {
  const catalog = new URL(catalogUrl);
  const origin = new URL(callerOrigin).origin;
  if (!['http:', 'https:'].includes(catalog.protocol) || catalog.origin !== origin || catalog.username || catalog.password) {
    throw new Error("Static catalog must be a same-origin HTTP(S) URL without credentials.");
  }

  return {
    async city_catalog(args, { requestId = null, signal } = {}) {
      if (typeof args.city !== "string" || (args.interests !== undefined && !Array.isArray(args.interests))) {
        throw new Error("city must be a string and interests must be an array.");
      }
      assertSignal(signal);
      const response = await fetchImpl(catalog.href, {
        method: "GET",
        credentials: "omit",
        redirect: "error",
        headers: { Accept: "application/json" },
        signal
      });
      if (!response.ok) throw new Error(`catalog.json returned HTTP ${response.status}.`);
      if (response.url && new URL(response.url).origin !== origin) throw new Error("Static catalog redirect changed origin and was blocked.");
      const payload = validateCatalog(await response.json());
      if (!Object.hasOwn(payload.cities, args.city)) throw new Error("No demonstration catalog for that city.");
      assertSignal(signal);
      return {
        request_id: requestId,
        data: {
          city: args.city,
          venues: clone(payload.cities[args.city]),
          data_status: payload.data_status,
          notice: payload.notice
        },
        verified_business_outcome: false
      };
    },

    save_trip(args, { requestId, signal } = {}) {
      if (typeof requestId !== "string" || !IDEMPOTENCY_KEY.test(requestId) || typeof args.title !== "string" || typeof args.summary !== "string" || args.title.length > 120 || args.summary.length > 2000) {
        throw new Error("A valid Idempotency-Key, title, and summary are required.");
      }
      assertSignal(signal);
      const fingerprint = JSON.stringify(args);
      const store = readTripStore(storage);
      const existing = store[requestId];
      if (existing && existing.fingerprint !== fingerprint) {
        throw new Error("Idempotency key was already used with different arguments.");
      }
      if (existing) {
        assertSignal(signal);
        return { receipt: clone(existing.receipt), verified_business_outcome: false };
      }
      const receipt = {
        request_id: requestId,
        status: "stored-locally",
        title: args.title,
        verified_business_outcome: false
      };
      store[requestId] = { fingerprint, receipt };
      try {
        storage.setItem(TRIP_STORAGE_KEY, JSON.stringify(store));
      } catch {
        throw new Error("Local trip storage is unavailable.");
      }
      assertSignal(signal);
      return { receipt: clone(receipt), verified_business_outcome: false };
    }
  };
}

export { TRIP_STORAGE_KEY };
