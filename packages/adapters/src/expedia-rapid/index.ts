export {
  DEMO_API_KEY,
  DEMO_SHARED_SECRET,
  MAX_TIMESTAMP_DRIFT_SECONDS,
  createEanAuthHeader,
  resolveDemoSecret,
  verifyExpediaRapidAuth,
} from "./auth.js";
export {
  PROPERTY_BY_ID,
  SYNTHETIC_PROPERTIES,
  type MagicBehavior,
  type SyntheticPropertyFixture,
  type SyntheticRoomFixture,
} from "./fixtures.js";
export { createExpediaRapidHandler, type ExpediaRapidAdapterOptions } from "./handlers.js";
export { buildCancelPenalties, computeOccupancyPricing, parseOccupancy } from "./pricing.js";
export type * from "./types.js";
