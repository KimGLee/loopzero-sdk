/**
 * Published as `loopzero-sdk/subscription/server`.
 *
 * Serves subscriptions from a Node `http.Server`: `scanSubscriptions` writes the manifest of the
 * files under `app/subscriptions/`, and `mountSubscriptions` returns the `request` handler for
 * `/api/subscriptions/<name>` (Server-Sent Events) and the `upgrade` handler (WebSocket, through
 * the `ws` peer dependency).
 *
 * @experimental
 * @public
 */
export {
  type MountedSubscriptions,
  type MountOptions,
  mountSubscriptions,
  type ScanOptions,
  type SubscriptionManifest,
  type SubscriptionManifestEntry,
  scanSubscriptions,
} from "./internal/server-integration.js";
