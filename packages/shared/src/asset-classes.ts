// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod';

// Asset classes for allocation (#145, investments walkthrough §2, I6, I7). A security's class is,
// in order: the household's own (I7); Fiscus's list of common funds below, which can split a
// fund by what's in it (I6: a world fund is US and international stocks); its type (a stock,
// a bond, cash, crypto); or not known, when a fund isn't on the list. That last one counts as
// "Other" and is listed as not classified, never guessed from its name.

export const ASSET_CLASSES = [
  'us_stocks',
  'intl_stocks',
  'bonds',
  'cash',
  'real_estate',
  'crypto',
  'other',
] as const;
export const assetClassSchema = z.enum(ASSET_CLASSES);
export type AssetClass = z.infer<typeof assetClassSchema>;

export const ASSET_CLASS_LABELS: Record<AssetClass, string> = {
  us_stocks: 'US stocks',
  intl_stocks: 'International stocks',
  bonds: 'Bonds',
  cash: 'Cash',
  real_estate: 'Real estate',
  crypto: 'Crypto',
  other: 'Other',
};

/** A class, or a split across several, as shares adding up to 1. */
export type ClassWeights = Partial<Record<AssetClass, number>>;

interface KnownFund {
  classes: ClassWeights;
  sector: string;
}

const DIVERSIFIED = 'Diversified';
const fund = (classes: ClassWeights, sector = DIVERSIFIED): KnownFund => ({ classes, sector });
const us = fund({ us_stocks: 1 });
const intl = fund({ intl_stocks: 1 });
const bonds = fund({ bonds: 1 });
const cashLike = fund({ cash: 1 }, 'Cash');
const realEstate = fund({ real_estate: 1 }, 'Real estate');
const crypto = fund({ crypto: 1 }, 'Crypto');
const commodity = fund({ other: 1 }, 'Commodities');
const sector = (name: string) => fund({ us_stocks: 1 }, name);
/** A world fund: US and international stocks, roughly by global market weight. */
const world = fund({ us_stocks: 0.62, intl_stocks: 0.38 });

/**
 * Common US-listed funds and what they hold, by ticker. Public facts about broad index funds,
 * kept by hand; a world fund's split is approximate and moves with markets.
 */
export const KNOWN_FUNDS: Readonly<Record<string, KnownFund>> = {
  // US stocks: total market, large, mid, small, style, dividend.
  ...Object.fromEntries(
    [
      'VTI',
      'VOO',
      'IVV',
      'SPY',
      'SPLG',
      'SPTM',
      'ITOT',
      'SCHB',
      'SCHX',
      'SCHK',
      'IWV',
      'IWB',
      'VV',
      'MGC',
      'IWM',
      'VB',
      'VO',
      'VXF',
      'VUG',
      'VTV',
      'MGK',
      'MGV',
      'VBR',
      'VBK',
      'VOT',
      'VOE',
      'IWF',
      'IWD',
      'IWR',
      'IWN',
      'IWO',
      'IJH',
      'IJR',
      'IJK',
      'IJS',
      'MDY',
      'DIA',
      'RSP',
      'QQQ',
      'QQQM',
      'SCHG',
      'SCHV',
      'SCHA',
      'SCHM',
      'SCHD',
      'VYM',
      'VIG',
      'DGRO',
      'NOBL',
      'USMV',
      'IUSG',
      'IUSV',
      'SPYG',
      'SPYV',
      'VONE',
      'VTHR',
      'VTWO',
      'AVUS',
      'AVUV',
      'DFAC',
      'FXAIX',
      'FSKAX',
      'FZROX',
      'FNILX',
      'FSMDX',
      'FSSNX',
      'VTSAX',
      'VFIAX',
      'VIGAX',
      'VSMAX',
      'VIMAX',
      'SWTSX',
      'SWPPX',
      'RSPT',
    ].map((t) => [t, us]),
  ),
  // International stocks: developed, emerging, total.
  ...Object.fromEntries(
    [
      'VXUS',
      'IXUS',
      'VEU',
      'ACWX',
      'VEA',
      'IEFA',
      'EFA',
      'SCHF',
      'SPDW',
      'VWO',
      'IEMG',
      'EEM',
      'SCHE',
      'SPEM',
      'VGK',
      'VPL',
      'EWJ',
      'VSS',
      'SCZ',
      'AVDE',
      'AVEM',
      'DFAI',
      'VTIAX',
      'FTIHX',
      'FZILX',
      'FSPSX',
      'FPADX',
      'SWISX',
      'VTMGX',
      'VEMAX',
    ].map((t) => [t, intl]),
  ),
  VT: world,
  ACWI: world,
  VTWAX: world,
  // Bonds.
  ...Object.fromEntries(
    [
      'BND',
      'AGG',
      'BNDX',
      'SCHZ',
      'IUSB',
      'TLT',
      'IEF',
      'IEI',
      'GOVT',
      'VGIT',
      'VGLT',
      'BSV',
      'BIV',
      'BLV',
      'LQD',
      'VCIT',
      'VCSH',
      'VCLT',
      'MUB',
      'VTEB',
      'TIP',
      'SCHP',
      'VTIP',
      'STIP',
      'HYG',
      'JNK',
      'USHY',
      'EMB',
      'BNDW',
      'FXNAX',
      'VBTLX',
      'VBTIX',
      'SWAGX',
      'FTBFX',
      'VTABX',
      'VWIUX',
      'VBIRX',
      'SHY',
      'VGSH',
    ].map((t) => [t, bonds]),
  ),
  // Treasury bills and money market funds: as good as cash.
  ...Object.fromEntries(
    ['SGOV', 'BIL', 'SHV', 'USFR', 'TFLO', 'VMFXX', 'SPAXX', 'FDRXX', 'SWVXX', 'VUSXX'].map((t) => [
      t,
      cashLike,
    ]),
  ),
  ...Object.fromEntries(
    ['VNQ', 'SCHH', 'IYR', 'XLRE', 'USRT', 'FREL', 'VNQI', 'RWO', 'VGSLX'].map((t) => [
      t,
      realEstate,
    ]),
  ),
  ...Object.fromEntries(
    ['IBIT', 'FBTC', 'GBTC', 'BITB', 'ARKB', 'BITO', 'ETHA', 'ETHE', 'FETH'].map((t) => [
      t,
      crypto,
    ]),
  ),
  ...Object.fromEntries(['GLD', 'IAU', 'GLDM', 'SLV', 'DBC', 'PDBC'].map((t) => [t, commodity])),
  // US sector funds.
  XLK: sector('Technology'),
  VGT: sector('Technology'),
  SMH: sector('Technology'),
  SOXX: sector('Technology'),
  XLF: sector('Financials'),
  VFH: sector('Financials'),
  XLV: sector('Health care'),
  VHT: sector('Health care'),
  XLE: sector('Energy'),
  VDE: sector('Energy'),
  XLY: sector('Consumer discretionary'),
  VCR: sector('Consumer discretionary'),
  XLP: sector('Consumer staples'),
  VDC: sector('Consumer staples'),
  XLI: sector('Industrials'),
  VIS: sector('Industrials'),
  XLU: sector('Utilities'),
  VPU: sector('Utilities'),
  XLB: sector('Materials'),
  VAW: sector('Materials'),
  XLC: sector('Communication services'),
  VOX: sector('Communication services'),
};

export interface Classification {
  /** Its class, or its split across several (shares adding up to 1). */
  classes: ClassWeights;
  /**
   * Where the class came from: the household's own (I7), Fiscus's list of common funds, the
   * security's type, or not known (counted as Other, and listed as not classified).
   */
  source: 'household' | 'fiscus' | 'type' | 'unknown';
  /** Its sector, when known: the household's, or the list's. */
  sector: string | null;
}

/** A security's class and sector: see the top. */
export function classify(s: {
  ticker: string | null;
  type: string;
  assetClass: AssetClass | null;
  sector: string | null;
}): Classification {
  const known = s.ticker ? KNOWN_FUNDS[s.ticker.toUpperCase()] : undefined;
  const sectorOf = s.sector ?? known?.sector ?? (s.type === 'cash' ? 'Cash' : null);
  if (s.assetClass) {
    return { classes: { [s.assetClass]: 1 }, source: 'household', sector: sectorOf };
  }
  if (known) return { classes: known.classes, source: 'fiscus', sector: sectorOf };
  const byType: Partial<Record<string, AssetClass>> = {
    stock: 'us_stocks',
    bond: 'bonds',
    cash: 'cash',
    crypto: 'crypto',
  };
  const cls = byType[s.type];
  return cls
    ? { classes: { [cls]: 1 }, source: 'type', sector: sectorOf }
    : { classes: { other: 1 }, source: 'unknown', sector: sectorOf };
}
