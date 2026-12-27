import { CURRENCY_MAP } from "./datasets.generated.js";

/**
 * Deterministic synthetic FX rates relative to 1 USD for realistic multi-currency
 * pricing in mock environments across all 151 ISO 4217 currencies. Not live market rates.
 */
export const SYNTHETIC_USD_RATES: Readonly<Record<string, number>> = {
  AED: 3.67,
  AFN: 70.0,
  ALL: 93.0,
  AMD: 390.0,
  AOA: 910.0,
  ARS: 1050.0,
  AUD: 1.53,
  AWG: 1.79,
  AZN: 1.7,
  BAM: 1.8,
  BBD: 2.0,
  BDT: 120.0,
  BHD: 0.377,
  BIF: 2900.0,
  BMD: 1.0,
  BND: 1.34,
  BOB: 6.91,
  BRL: 5.75,
  BSD: 1.0,
  BTN: 84.2,
  BWP: 13.6,
  BYN: 3.28,
  BZD: 2.0,
  CAD: 1.38,
  CDF: 2850.0,
  CHF: 0.88,
  CLP: 960.0,
  CNY: 7.15,
  COP: 4300.0,
  CRC: 512.0,
  CUP: 24.0,
  CVE: 101.5,
  CZK: 23.4,
  DJF: 177.7,
  DKK: 6.86,
  DOP: 60.5,
  DZD: 134.0,
  EGP: 49.5,
  ERN: 15.0,
  ETB: 125.0,
  EUR: 0.92,
  FJD: 2.26,
  GBP: 0.79,
  GEL: 2.75,
  GHS: 15.5,
  GIP: 0.79,
  GMD: 71.0,
  GNF: 8650.0,
  GTQ: 7.72,
  GYD: 209.0,
  HKD: 7.78,
  HNL: 25.2,
  HTG: 131.0,
  HUF: 375.0,
  IDR: 15800.0,
  ILS: 3.72,
  INR: 84.2,
  IQD: 1310.0,
  IRR: 42000.0,
  ISK: 138.0,
  JMD: 158.0,
  JOD: 0.709,
  JPY: 152.0,
  KES: 129.0,
  KGS: 86.5,
  KHR: 4060.0,
  KMF: 452.0,
  KPW: 900.0,
  KRW: 1385.0,
  KWD: 0.307,
  KYD: 0.833,
  KZT: 495.0,
  LAK: 21900.0,
  LBP: 89500.0,
  LKR: 295.0,
  LRD: 195.0,
  LSL: 17.8,
  LYD: 4.85,
  MAD: 9.95,
  MDL: 18.0,
  MGA: 4620.0,
  MKD: 56.6,
  MMK: 2100.0,
  MNT: 3400.0,
  MOP: 8.01,
  MRU: 39.8,
  MUR: 46.5,
  MVR: 15.4,
  MWK: 1735.0,
  MXN: 19.8,
  MYR: 4.42,
  MZN: 63.9,
  NAD: 17.8,
  NGN: 1620.0,
  NIO: 36.8,
  NOK: 10.9,
  NPR: 134.7,
  NZD: 1.66,
  OMR: 0.385,
  PAB: 1.0,
  PEN: 3.76,
  PGK: 3.96,
  PHP: 58.2,
  PKR: 278.0,
  PLN: 4.02,
  PYG: 7800.0,
  QAR: 3.64,
  RON: 4.58,
  RSD: 107.6,
  RUB: 96.0,
  RWF: 1370.0,
  SAR: 3.75,
  SBD: 8.45,
  SCR: 13.8,
  SDG: 601.0,
  SEK: 10.6,
  SGD: 1.34,
  SLE: 22.6,
  SOS: 571.0,
  SRD: 35.0,
  SSP: 1300.0,
  STN: 22.5,
  SYP: 13000.0,
  SZL: 17.8,
  THB: 34.0,
  TJS: 10.7,
  TMT: 3.5,
  TND: 3.12,
  TOP: 2.36,
  TRY: 34.5,
  TTD: 6.78,
  TWD: 32.3,
  TZS: 2680.0,
  UAH: 41.4,
  UGX: 3680.0,
  USD: 1.0,
  UYU: 42.2,
  UZS: 12800.0,
  VES: 46.0,
  VND: 25000.0,
  VUV: 119.0,
  WST: 2.75,
  XAF: 603.5,
  XCD: 2.7,
  XCG: 1.79,
  XOF: 603.5,
  XPF: 109.8,
  YER: 250.0,
  ZAR: 17.8,
  ZMW: 26.8,
  ZWG: 25.5,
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
