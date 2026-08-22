// The 18 top leagues to scan, with API-Football league IDs.
// League IDs reference: https://dashboard.api-football.com (Leagues endpoint).

export interface LeagueConfig {
  id: number; // API-Football league id
  name: string;
  country: string;
}

export const LEAGUES: LeagueConfig[] = [
  { id: 39, name: 'Premier League', country: 'England' },
  { id: 140, name: 'La Liga', country: 'Spain' },
  { id: 78, name: 'Bundesliga', country: 'Germany' },
  { id: 61, name: 'Ligue 1', country: 'France' },
  { id: 135, name: 'Serie A', country: 'Italy' },
  { id: 179, name: 'Premiership', country: 'Scotland' },
  { id: 88, name: 'Eredivisie', country: 'Netherlands' },
  { id: 98, name: 'J1 League', country: 'Japan' },
  { id: 253, name: 'Major League Soccer', country: 'USA' },
  { id: 292, name: 'K League 1', country: 'South Korea' },
  { id: 188, name: 'A-League', country: 'Australia' },
  { id: 296, name: 'Thai League 1', country: 'Thailand' },
  { id: 307, name: 'Saudi Pro League', country: 'Saudi Arabia' },
  { id: 203, name: 'Süper Lig', country: 'Turkey' },
  { id: 2, name: 'UEFA Champions League', country: 'World' },
  { id: 3, name: 'UEFA Europa League', country: 'World' },
  { id: 848, name: 'UEFA Europa Conference League', country: 'World' },
  { id: 17, name: 'AFC Champions League', country: 'World' },
];

export const LEAGUE_IDS = LEAGUES.map((l) => l.id);

export function leagueById(id: number): LeagueConfig | undefined {
  return LEAGUES.find((l) => l.id === id);
}

/**
 * API-Football encodes a season by its starting year. Most leagues starting
 * in Aug run e.g. "2026" for the 2026/27 campaign; calendar-year leagues
 * (J1, MLS, K1, Thai, etc.) use the current year. We default to the current
 * year and allow override via the SEASON env var.
 */
export function currentSeason(now: Date = new Date()): number {
  const envSeason = typeof process !== 'undefined' ? process.env?.SEASON : undefined;
  if (envSeason) return Number(envSeason);
  return now.getUTCFullYear();
}

