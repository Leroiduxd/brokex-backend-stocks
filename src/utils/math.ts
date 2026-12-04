export const BPS = 10_000n;
export const WAD = 10n ** 18n;
export const RAY = 10n ** 27n;
export const USDC_DECIMALS = 6;
export const BRK_USDC_DECIMALS = 9;
export const PRICE_DECIMALS = 18;
export const SECONDS_PER_YEAR = 365n * 24n * 3600n;

export const ORDER_TYPE_NAMES = [
  "LIMIT_OPEN_LONG",
  "LIMIT_OPEN_SHORT",
  "LIMIT_CLOSE_LONG",
  "LIMIT_CLOSE_SHORT",
  "STOP_LOSS_LONG",
  "TAKE_PROFIT_LONG",
  "STOP_LOSS_SHORT",
  "TAKE_PROFIT_SHORT",
] as const;

export type OrderTypeName = (typeof ORDER_TYPE_NAMES)[number];

export function orderTypeName(idx: number): OrderTypeName {
  return ORDER_TYPE_NAMES[idx] ?? "LIMIT_OPEN_LONG";
}

export function isLongOrderType(idx: number): boolean {
  return idx === 0 || idx === 2 || idx === 4 || idx === 5;
}

export function isShortOrderType(idx: number): boolean {
  return idx === 1 || idx === 3 || idx === 6 || idx === 7;
}

export function mulDivFloor(a: bigint, b: bigint, denom: bigint): bigint {
  if (denom === 0n) return 0n;
  return (a * b) / denom;
}

export function mulDivCeil(a: bigint, b: bigint, denom: bigint): bigint {
  if (denom === 0n) return 0n;
  const prod = a * b;
  if (prod === 0n) return 0n;
  return (prod + denom - 1n) / denom;
}

export function priceScaleFactor(assetDecimals: number): bigint {
  if (assetDecimals >= USDC_DECIMALS) {
    return 10n ** BigInt(18 + assetDecimals - USDC_DECIMALS);
  }
  return 10n ** BigInt(18 - (USDC_DECIMALS - assetDecimals));
}

export function sqrtPriceX96ToPrice18(
  sqrtPriceX96: bigint,
  usdcIsToken0: boolean,
  assetDecimals: number
): bigint {
  if (sqrtPriceX96 === 0n) return 0n;
  const scale = priceScaleFactor(assetDecimals);
  const q192 = 1n << 192n;
  const ratioX192 = sqrtPriceX96 * sqrtPriceX96;
  if (ratioX192 === 0n) return 0n;
  if (usdcIsToken0) {
    return (q192 * scale) / ratioX192;
  }
  return (ratioX192 * scale) / q192;
}

export function sharesToUsdc(shares: bigint, price18: bigint, assetDecimals: number): bigint {
  if (shares === 0n || price18 === 0n) return 0n;
  return (shares * price18) / priceScaleFactor(assetDecimals);
}

export function sharesToUsdcCeil(shares: bigint, price18: bigint, assetDecimals: number): bigint {
  if (shares === 0n || price18 === 0n) return 0n;
  return mulDivCeil(shares, price18, priceScaleFactor(assetDecimals));
}

export function formatBigIntDecimal(value: bigint, decimals: number, precision = 6): string {
  const neg = value < 0n;
  const abs = neg ? -value : value;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const frac = abs % base;
  if (precision === 0) return `${neg ? "-" : ""}${whole.toString()}`;
  const fracStr = frac.toString().padStart(decimals, "0").slice(0, precision);
  return `${neg ? "-" : ""}${whole.toString()}.${fracStr}`;
}

export function stringifyWithBigInt(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
}
