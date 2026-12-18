export {
  HOTELBEDS_CLOCK_SKEW_SECONDS,
  HOTELBEDS_DEMO_API_KEY,
  HOTELBEDS_DEMO_SECRET,
  createHotelbedsSignature,
  resolveHotelbedsDemoSecret,
  verifyHotelbedsAuth,
} from "./auth.js";
export { createHotelbedsHandler, type HotelbedsAdapterOptions } from "./handlers.js";
