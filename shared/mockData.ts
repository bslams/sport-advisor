import { LEAGUES } from './leagues.js';
import {
  MatchResult,
  MatchOutcome,
  MetricKey,
  METRIC_KEYS,
  ScanPayload,
  TeamStatRow,
} from './types.js';
import { aggregateMetric } from './stats.js';

// A small roster of well-known teams per league for realistic-looking demo data.
const TEAMS: Record<number, string[]> = {
  39: ['Arsenal', 'Manchester City', 'Liverpool', 'Chelsea', 'Tottenham'],
  40: ['Burnley', 'West Bromwich Albion', 'Blackburn Rovers', 'Middlesbrough', 'Derby County'],
  48: ['Arsenal', 'Manchester City', 'Liverpool', 'Chelsea', 'Tottenham'],
  45: ['Arsenal', 'Manchester City', 'Liverpool', 'Chelsea', 'Tottenham'],
  140: ['Real Madrid', 'Barcelona', 'Atletico Madrid', 'Sevilla', 'Real Sociedad'],
  78: ['Bayern Munich', 'Bayer Leverkusen', 'Borussia Dortmund', 'RB Leipzig', 'VfB Stuttgart'],
  61: ['Paris Saint Germain', 'Marseille', 'Monaco', 'Lyon', 'Lille'],
  135: ['Inter', 'Juventus', 'AC Milan', 'Napoli', 'Roma'],
  179: ['Celtic', 'Rangers', 'Aberdeen', 'Hearts'],
  88: ['PSV', 'Ajax', 'Feyenoord', 'AZ Alkmaar'],
  98: ['Vissel Kobe', 'Kawasaki Frontale', 'Urawa Reds', 'Yokohama F Marinos'],
  253: ['Inter Miami', 'LA Galaxy', 'LAFC', 'Seattle Sounders'],
  772: ['Club America', 'Inter Miami', 'Monterrey', 'Chicago Fire'],
  292: ['Ulsan Hyundai', 'Jeonbuk Motors', 'Pohang Steelers', 'FC Seoul'],
  169: ['Wuhan Three Towns', 'Tianjin Jinmen Tiger', 'Chengdu Rongcheng', 'Shanghai Shenhua'],
  188: ['Melbourne City', 'Sydney FC', 'Melbourne Victory', 'Central Coast'],
  296: ['Buriram United', 'BG Pathum United', 'Bangkok United', 'Port FC'],
  307: ['Al Hilal', 'Al Nassr', 'Al Ittihad', 'Al Ahli'],
  203: ['Galatasaray', 'Fenerbahce', 'Besiktas', 'Trabzonspor'],
  94: ['Benfica', 'Porto', 'Sporting CP', 'Braga', 'Vitoria Guimaraes'],
  207: ['Young Boys', 'Basel', 'Servette', 'Lugano', 'Zurich'],
  103: ['Bodo/Glimt', 'Molde', 'Rosenborg', 'Brann', 'Viking'],
  244: ['HJK Helsinki', 'KuPS', 'SJK', 'Inter Turku', 'Ilves'],
  113: ['Malmo FF', 'AIK', 'Djurgarden', 'Hammarby', 'IFK Goteborg'],
  144: ['Club Brugge', 'Anderlecht', 'Genk', 'Antwerp', 'Union SG', 'Gent'],
  262: ['America', 'Guadalajara', 'Cruz Azul', 'Monterrey', 'Tigres UANL', 'Pumas UNAM'],
  71: ['Flamengo', 'Palmeiras', 'Sao Paulo', 'Corinthians', 'Fluminense', 'Botafogo'],
  128: ['River Plate', 'Boca Juniors', 'Racing Club', 'Independiente', 'San Lorenzo', 'Velez Sarsfield'],
  2: ['Arsenal', 'Real Madrid', 'Inter', 'Paris Saint Germain', 'Manchester City'],
  3: ['Roma', 'Marseille', 'Ajax', 'Rangers'],
  848: ['Fiorentina', 'Aston Villa', 'Lille', 'Feyenoord'],
  17: ['Al Hilal', 'Ulsan Hyundai', 'Vissel Kobe', 'Buriram United'],
};

// Deterministic pseudo-random so demo data is stable per team+metric.
function seeded(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

function buildHistory(
  seedKey: string,
  count: number,
  opponents: string[],
): MatchResult[] {
  const rng = seeded(seedKey);
  const baseRate = 0.55 + rng() * 0.4; // 55%-95% hit tendency
  const out: MatchResult[] = [];
  for (let i = 0; i < count; i++) {
    const d = new Date();
    d.setDate(d.getDate() - (i + 1) * 4);
    out.push({
      fixtureId: Number(`${seedKey.length}${i}`.slice(0, 8)) + i,
      date: d.toISOString(),
      opponent: opponents[(i + 1) % opponents.length],
      hit: rng() < baseRate,
    });
  }
  return out;
}

/** Deterministic latest-5 W/D/L form for demo data (most recent first). */
function buildForm(seedKey: string): MatchOutcome[] {
  const rng = seeded(seedKey);
  const out: MatchOutcome[] = [];
  for (let i = 0; i < 5; i++) {
    const r = rng();
    out.push(r < 0.45 ? 'W' : r < 0.7 ? 'D' : 'L');
  }
  return out;
}

function metricMap(
  seedBase: string,
  count: number,
  opponents: string[],
): Record<MetricKey, ReturnType<typeof aggregateMetric>> {
  return METRIC_KEYS.reduce((acc, k) => {
    const history = buildHistory(seedBase + k, count, opponents);
    const implied = 45 + Math.round(seeded('imp' + seedBase + k)() * 40);
    acc[k] = aggregateMetric(history, implied);
    return acc;
  }, {} as Record<MetricKey, ReturnType<typeof aggregateMetric>>);
}

export function buildMockPayload(season: number): ScanPayload {
  const rows: TeamStatRow[] = [];
  let teamIdSeq = 1000;

  for (const league of LEAGUES) {
    const teams = TEAMS[league.id] ?? [];
    teams.forEach((teamName, idx) => {
      const seasonPlayed = 6 + ((idx * 3 + league.id) % 12); // 6-17 matches
      const seedBase = `${league.id}-${teamName}-`;
      const opponents = teams.filter((t) => t !== teamName);

      // Pair teams up for a realistic RECIPROCAL "next fixture" (0v1, 2v3,
      // ...) so two opposing teams share the same fixtureId/date/opponent —
      // this is what lets the on-screen Head-to-Head section find real
      // overlaps in mock/demo data too, not just live provider data. A
      // league with an odd team count leaves one team without a partner
      // (a "bye", same as a real season's odd-team round) — it still gets a
      // next fixture, just a unique fixtureId with no reciprocal opponent.
      const pairIndex = Math.floor(idx / 2);
      const partnerIdx = idx % 2 === 0 ? idx + 1 : idx - 1;
      const partner: string | undefined = teams[partnerIdx];

      const nextDate = new Date();
      nextDate.setDate(nextDate.getDate() + (pairIndex % 3)); // today / +1 / +2

      rows.push({
        teamId: teamIdSeq++,
        teamName,
        leagueId: league.id,
        leagueName: league.name,
        seasonMatchesPlayed: seasonPlayed,
        form: buildForm(seedBase + 'form'),
        lastN: metricMap(seedBase + 'lastN', Math.min(10, seasonPlayed), opponents),
        season: metricMap(seedBase + 'season', seasonPlayed, opponents),
        nextFixture: {
          fixtureId: partner ? league.id * 1000 + pairIndex : teamIdSeq * 7,
          date: nextDate.toISOString(),
          opponent: partner ?? opponents[idx % opponents.length] ?? 'TBD',
          home: idx % 2 === 0,
        },
      });
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    source: 'mock',
    season,
    rows,
  };
}
