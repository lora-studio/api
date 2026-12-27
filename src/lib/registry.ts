export class RegistryUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RegistryUnavailableError";
  }
}

interface RegistryIndexPayload {
  models?: Array<{ id?: unknown }>;
}

const CACHE_TTL_SECONDS = 900;

function extractModelIds(payload: unknown): Set<string> {
  if (typeof payload !== "object" || payload === null) {
    throw new RegistryUnavailableError("Registry index must be a JSON object.");
  }
  const models = (payload as RegistryIndexPayload).models;
  if (!Array.isArray(models)) {
    throw new RegistryUnavailableError("Registry index is missing a models array.");
  }
  const ids = new Set<string>();
  for (const entry of models) {
    if (typeof entry === "object" && entry !== null && typeof entry.id === "string") {
      ids.add(entry.id);
    }
  }
  return ids;
}

export async function getKnownModelIds(registryUrl: string): Promise<Set<string>> {
  const cacheKey = new Request(registryUrl, { method: "GET" });
  const cache = caches.default;

  try {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const data: unknown = await cached.json();
      return extractModelIds(data);
    }
  } catch (error) {
    console.warn("Registry cache read failed:", error);
  }

  let response: Response;
  try {
    response = await fetch(registryUrl, {
      headers: { Accept: "application/json" },
    });
  } catch (error) {
    throw new RegistryUnavailableError(`Failed to fetch registry from ${registryUrl}.`, {
      cause: error,
    });
  }

  if (!response.ok) {
    throw new RegistryUnavailableError(
      `Registry returned HTTP ${response.status} from ${registryUrl}.`,
    );
  }

  const bodyText = await response.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch (error) {
    throw new RegistryUnavailableError("Registry index returned invalid JSON.", {
      cause: error,
    });
  }

  const modelIds = extractModelIds(parsed);

  try {
    const toCache = new Response(bodyText, {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": `public, max-age=${CACHE_TTL_SECONDS}`,
      },
    });
    await cache.put(cacheKey, toCache);
  } catch (error) {
    console.warn("Registry cache write failed:", error);
  }

  return modelIds;
}
