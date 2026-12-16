/** From the `{ provider, model }` a caller writes to the embedding runtime. @internal */

/** Catalog shape shared between sdk-memory peer and local MEMORY_EMBEDDING_ADAPTERS. */
export interface EmbeddingCatalog {
  [provider: string]: { create(opts: Record<string, unknown>): Promise<unknown> } | undefined;
}

/**
 * Resolve an embedding runtime from a provider catalog. Throws the canonical
 * "Unknown embedding provider" error when the provider is not in the catalog.
 */
/** The runtime `embeddingOpts` names, or undefined without one. */
export async function resolveEmbedding(
  embeddingOpts: { provider: string; model?: string } | undefined,
  catalog: EmbeddingCatalog,
): Promise<unknown> {
  if (embeddingOpts === undefined) return undefined;
  const adapter = catalog[embeddingOpts.provider];
  if (adapter === undefined) {
    throw new Error(
      `Unknown embedding provider "${embeddingOpts.provider}". Supported: ${Object.keys(catalog).join(", ")}.`,
    );
  }
  return adapter.create(embeddingOpts.model !== undefined ? { model: embeddingOpts.model } : {});
}
