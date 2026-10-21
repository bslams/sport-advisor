// The Odds API (https://the-odds-api.com) integration — OPTIONAL.
// Free tier = 500 requests/month. Provides market-implied probabilities for
// Over/Under 2.5 (totals) and Asian handicap (spreads), which power the
// "compare with provider rate" rule. Requires ODDS_API_KEY. If the key is
// missing or a league isn't supported, those metrics keep impliedPercent = null
// (shown as "no data" for comparison).

import { fetchWithRateLimit } from './rateLimit.js';

const BASE = 'https://api.the-odds-api.com/v4';

// API-Football league id → The Odds API sport key (only supported leagues).
const SPORT_KEYS: Record<number, string> = {
  39: 'soccer_epl',
  140: 'soccer_spain_la_liga',
  78: 'soccer_germany_bundesliga',
  61: 'soccer_france_ligue_one',
  135: 'soccer_italy_serie_a',
  179: 'soccer_spl',
  88: 'soccer_netherlands_eredivisie',
  98: 'soccer_japan_j_league',
  253: 'soccer_usa_mls',
  292: 'soccer_korea_kleague1',
  188: 'soccer_australia_aleague',
  203: 'soccer_turkey_super_league',
  2: 'soccer_uefa_champs_league',
  3: 'soccer_uefa_europa_league',
  848: 'soccer_uefa_europa_conference_league',
  // Not supported by The Odds API: Thai L1 (296), Saudi (307), AFC CL (17).
};

interface OddsOutcome {
  name: string;
  price: number;
  point?: number;
}
interface OddsMarket {
  key: string;
  outcomes: OddsOutcome[];
}
interface OddsEvent {
  home_team: string;
  away_team: string;
  commence_time: string;
  bookmakers: { markets: OddsMarket[] }[];
}

/** Implied probabilities extracted for one fixture. */
export interface FixtureOdds {
  over25: number | null; // %
  under25: number | null; // %
  homeHandicap: number | null; // % home covers the spread
  awayHandicap: number | null; // % away covers the spread
}

export function normalizeTeam(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(fc|cf|afc|sc|club|city|united|de|the)\b/g, '')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

function impliedFromPair(a: number, b: number): [number, number] {
  // Remove the vig: normalize the two inverse-odds so they sum to 100%.
  const ia = 1 / a;
  const ib = 1 / b;
  const sum = ia + ib;
  return [
    Math.round((ia / sum) * 1000) / 10,
    Math.round((ib / sum) * 1000) / 10,
  ];
}

function extractFixtureOdds(ev: OddsEvent): FixtureOdds {
  const result: FixtureOdds = {
    over25: null,
    under25: null,
    homeHandicap: null,
    awayHandicap: null,
  };

  for (const bk of ev.bookmakers) {
    for (const market of bk.markets) {
      if (market.key === 'totals' && result.over25 === null) {
        const over = market.outcomes.find(
          (o) => o.name.toLowerCase() === 'over' && o.point === 2.5,
        );
        const under = market.outcomes.find(
          (o) => o.name.toLowerCase() === 'under' && o.point === 2.5,
        );
        if (over && under) {
          const [ov, un] = impliedFromPair(over.price, under.price);
          result.over25 = ov;
          result.under25 = un;
        }
      }
      if (market.key === 'spreads' && result.homeHandicap === null) {
        const home = market.outcomes.find((o) => o.name === ev.home_team);
        const away = market.outcomes.find((o) => o.name === ev.away_team);
        if (home && away) {
          const [h, a] = impliedFromPair(home.price, away.price);
          result.homeHandicap = h;
          result.awayHandicap = a;
        }
      }
    }
  }
  return result;
}

/**
 * Fetches upcoming odds for a league and returns a lookup keyed by
 * `${normHome}|${normAway}`. Returns null when disabled/unsupported.
 */
// Set after an auth/quota failure (401/403/429). The Odds API answers 401 for
// an invalid key AND for an exhausted monthly quota, so retrying other
// leagues in the same run only wastes requests.
let oddsDisabledReason: string | null = null;

export async function fetchLeagueOdds(
  leagueId: number,
): Promise<Map<string, FixtureOdds> | null> {
  const key = process.env.ODDS_API_KEY;
  const sport = SPORT_KEYS[leagueId];
  if (!key || !sport || oddsDisabledReason) return null;

  try {
    const url = `${BASE}/sports/${sport}/odds?apiKey=${key}&regions=eu&markets=totals&oddsFormat=decimal`;
    const res = await fetchWithRateLimit(url);
    if (!res.ok) {
      console.warn(`[odds-api] ${sport} → ${res.status}`);
      if (res.status === 401 || res.status === 403 || res.status === 429) {
        oddsDisabledReason = `HTTP ${res.status}`;
        console.warn(
          `[odds-api] disabling odds requests for the rest of this run (${oddsDisabledReason}: invalid key or quota exhausted)`,
        );
      }
      return null;
    }
    const events = (await res.json()) as OddsEvent[];
    const map = new Map<string, FixtureOdds>();
    for (const ev of events) {
      const k = `${normalizeTeam(ev.home_team)}|${normalizeTeam(ev.away_team)}`;
      map.set(k, extractFixtureOdds(ev));
    }
    return map;
  } catch (err) {
    console.error('[odds-api] fetch failed', err);
    return null;
  }
}
