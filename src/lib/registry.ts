export class RegistryUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RegistryUnavailableError";
  }
}

export interface RegistryDatasetModel {
  id: string;
  tasks: Set<string>;
  engines: Set<string>;
}

export interface RegistryCatalog {
  modelIds: Set<string>;
  datasetModels: Map<string, RegistryDatasetModel>;
}

interface RegistryIndexPayload {
  models?: Array<{ id?: unknown }>;
  dataset_models?: Array<{ id?: unknown; tasks?: unknown; engines?: unknown }>;
}

const CACHE_TTL_SECONDS = 900;

function extractStringSet(raw: unknown): Set<string> {
  const result = new Set<string>();
  if (!Array.isArray(raw)) {
    return result;
  }
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) {
      result.add(item.trim());
    }
  }
  return result;
}

function extractCatalog(payload: unknown): RegistryCatalog {
  if (typeof payload !== "object" || payload === null) {
    throw new RegistryUnavailableError("Registry index must be a JSON object.");
  }
  const index = payload as RegistryIndexPayload;
  if (!Array.isArray(index.models)) {
    throw new RegistryUnavailableError("Registry index is missing a models array.");
  }

  const modelIds = new Set<string>();
  for (const entry of index.models) {
    if (typeof entry === "object" && entry !== null && typeof entry.id === "string") {
      modelIds.add(entry.id);
    }
  }

  const datasetModels = new Map<string, RegistryDatasetModel>();
  if (Array.isArray(index.dataset_models)) {
    for (const entry of index.dataset_models) {
      if (typeof entry === "object" && entry !== null && typeof entry.id === "string") {
        datasetModels.set(entry.id, {
          id: entry.id,
          tasks: extractStringSet(entry.tasks),
          engines: extractStringSet(entry.engines),
        });
      }
    }
  }

  return { modelIds, datasetModels };
}

export async function getRegistryCatalog(registryUrl: string): Promise<RegistryCatalog> {
  const cacheKey = new Request(registryUrl, { method: "GET" });
  const cache = caches.default;

  try {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const data: unknown = await cached.json();
      return extractCatalog(data);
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

  const catalog = extractCatalog(parsed);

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

  return catalog;
}

export async function getKnownModelIds(registryUrl: string): Promise<Set<string>> {
  const catalog = await getRegistryCatalog(registryUrl);
  return catalog.modelIds;
}

export async function getKnownDatasetModels(
  registryUrl: string,
): Promise<Map<string, RegistryDatasetModel>> {
  const catalog = await getRegistryCatalog(registryUrl);
  return catalog.datasetModels;
}
