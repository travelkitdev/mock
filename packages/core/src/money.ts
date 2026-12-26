import { CURRENCY_MAP } from "./datasets.generated.js";

/**
 * Deterministic synthetic FX rates relative to 1 USD for realistic multi-currency
 * pricing in mock environments. Not live market rates.
 */
const SYNTHETIC_USD_RATES: Record<string, number> = {
  USD: 1.0,
  EUR: 0.92,
  GBP: 0.79,
  TRY: 34.5,
  JPY: 152.0,
  CAD: 1.38,
  AUD: 1.53,
  CHF: 0.88,
  AED: 3.67,
  SAR: 3.75,
  SGD: 1.34,
  HKD: 7.78,
  SEK: 10.6,
  NOK: 10.9,
  DKK: 6.86,
  PLN: 4.02,
  CZK: 23.4,
  HUF: 375.0,
  MXN: 19.8,
  BRL: 5.75,
  INR: 84.2,
  KRW: 1385.0,
  THB: 34.0,
  KWD: 0.307,
  BHD: 0.377,
  OMR: 0.385,
  NZD: 1.66,
  ZAR: 17.8,
  CNY: 7.15,
};

export function isSupportedCurrency(code: string): boolean {
  return CURRENCY_MAP.has(code.toUpperCase());
}

export function getCurrencyMinorUnits(code: string): number {
  return CURRENCY_MAP.get(code.toUpperCase())?.minorUnits ?? 2;
}

/**
 * Converts a USD whole-dollar amount into integer minor units of the target ISO 4217 currency.
 */
export function usdToMinorUnits(usdAmount: number, targetCurrency: string): number {
  const code = targetCurrency.toUpperCase();
  const fx = SYNTHETIC_USD_RATES[code] ?? 1.0;
  const minorUnits = getCurrencyMinorUnits(code);
  const factor = 10 ** minorUnits;
  return Math.round(usdAmount * fx * factor);
}

/**
 * Converts a major-unit amount in `fromCurrency` into integer minor units of `toCurrency`
 * using the deterministic synthetic FX table (exact when `fromCurrency === toCurrency`).
 */
export function convertAmountToMinorUnits(
  amount: number,
  fromCurrency: string,
  toCurrency: string,
): number {
  const from = fromCurrency.toUpperCase();
  const to = toCurrency.toUpperCase();
  const toFactor = 10 ** getCurrencyMinorUnits(to);
  if (from === to) {
    return Math.round(amount * toFactor);
  }
  const fromFx = SYNTHETIC_USD_RATES[from] ?? 1.0;
  const toFx = SYNTHETIC_USD_RATES[to] ?? 1.0;
  const amountInToMajor = (amount / fromFx) * toFx;
  return Math.round(amountInToMajor * toFactor);
}

/**
 * Applies a basis-points or percentage change cleanly in integer minor units.
 * Example: applyPercentMinor(10000, 12) -> 11200.
 */
export function applyPercentMinor(amountMinor: number, percent: number): number {
  return Math.round((amountMinor * (100 + percent)) / 100);
}

/**
 * Computes tax portion from a base amount in integer minor units.
 */
export function computePercentMinor(amountMinor: number, percent: number): number {
  return Math.round((amountMinor * percent) / 100);
}

/**
 * Formats integer minor units as an exact decimal string respecting ISO 4217 minorUnits
 * (e.g. JPY -> "15200", USD -> "145.00", KWD -> "44.515").
 */
export function formatMinorUnits(amountMinor: number, currency: string): string {
  const minorUnits = getCurrencyMinorUnits(currency);
  const negative = amountMinor < 0;
  const abs = Math.abs(Math.round(amountMinor));

  if (minorUnits === 0) {
    return `${negative ? "-" : ""}${abs}`;
  }

  const factor = 10 ** minorUnits;
  const whole = Math.floor(abs / factor);
  const frac = String(abs % factor).padStart(minorUnits, "0");
  return `${negative ? "-" : ""}${whole}.${frac}`;
}
