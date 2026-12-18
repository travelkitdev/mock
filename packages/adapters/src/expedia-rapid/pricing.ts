import {
  addDays,
  applyPercentMinor,
  computePercentMinor,
  createPrng,
  formatMinorUnits,
  hashStringToSeed,
  toRapidDateTime,
  usdToMinorUnits,
} from "@travelkit/mock-core";
import type {
  ParsedOccupancy,
  RapidCancelPenalty,
  RapidDualCurrencyAmount,
  RapidNightlyCharge,
  RapidOccupancyPricing,
} from "./types.js";

/**
 * Parses an Expedia Rapid v3 occupancy parameter:
 * Examples:
 * - "2"       -> { adults: 2, childAges: [] }
 * - "2-9,4"   -> { adults: 2, childAges: [9, 4] }
 */
export function parseOccupancy(raw: string): ParsedOccupancy | null {
  const trimmed = raw.trim();
  const match = /^(\d+)(?:-([\d,]+))?$/.exec(trimmed);
  if (!match) return null;

  const adults = Number.parseInt(match[1]!, 10);
  if (!Number.isInteger(adults) || adults < 1 || adults > 14) return null;

  const childAges: number[] = [];
  if (match[2]) {
    const parts = match[2].split(",");
    if (parts.length > 6) return null;
    for (const part of parts) {
      if (!/^\d+$/.test(part)) return null;
      const age = Number.parseInt(part, 10);
      if (age < 0 || age > 17) return null;
      childAges.push(age);
    }
  }

  return { raw: trimmed, adults, childAges };
}

function dualAmount(minor: number, currency: string): RapidDualCurrencyAmount {
  const formatted = formatMinorUnits(minor, currency);
  return {
    billable_currency: { value: formatted, currency },
    request_currency: { value: formatted, currency },
  };
}

export interface ComputePricingInput {
  propertyId: string;
  roomId: string;
  rateId: string;
  checkin: string;
  nights: number;
  baseNightlyUsd: number;
  taxPercent: number;
  currency: string;
  occupancy: ParsedOccupancy;
  seed: number;
  priceMultiplierPercent?: number; // e.g., 12 for +12% price-changed
}

export function computeOccupancyPricing(input: ComputePricingInput): RapidOccupancyPricing {
  const currency = input.currency.toUpperCase();
  const extraAdults = Math.max(0, input.occupancy.adults - 2);
  const childCount = input.occupancy.childAges.length;
  const occupancyUsd = input.baseNightlyUsd + extraAdults * 35 + childCount * 15;

  const baseMinor = usdToMinorUnits(occupancyUsd, currency);
  const rng = createPrng(
    hashStringToSeed(
      `${input.seed}:${input.propertyId}:${input.roomId}:${input.rateId}:${input.checkin}:${input.occupancy.raw}`,
    ),
  );

  const nightly: RapidNightlyCharge[][] = [];
  let totalExclusiveMinor = 0;
  let totalTaxMinor = 0;

  for (let i = 0; i < input.nights; i++) {
    // Small deterministic per-night variance (-4% to +8%) so multi-night stays look realistic
    const variancePercent = Math.round((rng() * 12 - 4) * 10) / 10;
    let nightBaseMinor = Math.max(1, applyPercentMinor(baseMinor, variancePercent));
    if (input.priceMultiplierPercent) {
      nightBaseMinor = Math.max(1, applyPercentMinor(nightBaseMinor, input.priceMultiplierPercent));
    }
    const nightTaxMinor = computePercentMinor(nightBaseMinor, input.taxPercent);

    totalExclusiveMinor += nightBaseMinor;
    totalTaxMinor += nightTaxMinor;

    nightly.push([
      {
        type: "base_rate",
        value: formatMinorUnits(nightBaseMinor, currency),
        currency,
      },
      {
        type: "tax_and_service_fee",
        value: formatMinorUnits(nightTaxMinor, currency),
        currency,
      },
    ]);
  }

  const totalInclusiveMinor = totalExclusiveMinor + totalTaxMinor;
  const marketingFeeMinor = computePercentMinor(totalInclusiveMinor, 12);

  return {
    nightly,
    totals: {
      inclusive: dualAmount(totalInclusiveMinor, currency),
      exclusive: dualAmount(totalExclusiveMinor, currency),
      property_inclusive: dualAmount(totalInclusiveMinor, currency),
      marketing_fee: dualAmount(marketingFeeMinor, currency),
      gross_profit: dualAmount(marketingFeeMinor, currency),
      minimum_selling_price: dualAmount(totalInclusiveMinor, currency),
    },
  };
}

export function buildCancelPenalties(input: {
  refundable: boolean;
  checkin: string;
  checkout: string;
  currency: string;
  todayIso: string;
}): RapidCancelPenalty[] {
  const currency = input.currency.toUpperCase();
  if (!input.refundable) {
    return [
      {
        currency,
        start: toRapidDateTime(input.todayIso, "00:00:00"),
        end: toRapidDateTime(input.checkout, "23:59:00"),
        percent: "100%",
      },
    ];
  }

  const freeCancelCutoff = addDays(input.checkin, -2);
  const startDate = freeCancelCutoff > input.todayIso ? freeCancelCutoff : input.todayIso;
  return [
    {
      currency,
      start: toRapidDateTime(startDate, "23:59:00"),
      end: toRapidDateTime(input.checkout, "23:59:00"),
      nights: "1",
    },
  ];
}
