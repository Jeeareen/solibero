import { NextResponse } from 'next/server';
import { GET as fetchEventsRoute } from '../route';
import {
  pruneExpiredCachedLiveEvents,
  writeCachedLiveEvents,
} from '../../../../lib/events/liveEventsCache';
import type { AppEvent } from '../../../../types/event';

export const maxDuration = 60;

const DEFAULT_SYNC_COUNTRIES = ['US', 'GB', 'AT', 'DE', 'TR', 'FR', 'ES', 'IT', 'NL', 'CA'];

function isAuthorized(req: Request): boolean {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) return true;
  const auth = req.headers.get('authorization');
  return auth === `Bearer ${cronSecret}`;
}

async function runSync(req: Request) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const countriesParam = searchParams.get('countries');
  const countries = countriesParam
    ? countriesParam
        .split(',')
        .map((c) => c.trim().toUpperCase())
        .filter((c) => /^[A-Z]{2}$/.test(c))
    : DEFAULT_SYNC_COUNTRIES;

  const perCountryParam = parseInt(searchParams.get('perCountry') || '60', 10);
  const perCountry =
    Number.isFinite(perCountryParam) && perCountryParam >= 10
      ? Math.min(perCountryParam, 100)
      : 60;

  const pruned = await pruneExpiredCachedLiveEvents();
  const results: Record<string, { fetched: number; written: number; rateLimited?: boolean }> = {};
  let totalWritten = 0;
  let rateLimited = false;
  const allSyncedEvents: AppEvent[] = [];

  for (const country of countries) {
    const internalReq = new Request(
      `http://localhost/api/events?country=${encodeURIComponent(country)}&page=1&pageSize=${perCountry}&refresh=1`
    );
    const res = await fetchEventsRoute(internalReq);
    const data = await res.json().catch(() => ({ events: [] }));
    const events: AppEvent[] = Array.isArray(data?.events) ? data.events : [];

    if (events.length > 0) {
      const written = await writeCachedLiveEvents(events, country, { markSynced: true });
      totalWritten += written;
      allSyncedEvents.push(...events);
      results[country] = { fetched: events.length, written };
    } else {
      results[country] = {
        fetched: 0,
        written: 0,
        ...(data?.rateLimited ? { rateLimited: true } : {}),
      };
    }

    if (data?.rateLimited) {
      rateLimited = true;
      break;
    }
  }

  // Update the global 'ALL' metadata marker so unfiltered /discover and /map reads hit Firestore too
  if (allSyncedEvents.length > 0) {
    await writeCachedLiveEvents(allSyncedEvents.slice(0, 100), 'ALL', { markSynced: true });
  }

  return NextResponse.json({
    ok: !rateLimited,
    syncedCountries: Object.keys(results).length,
    totalWritten,
    pruned,
    rateLimited,
    results,
  });
}

export async function GET(req: Request) {
  return runSync(req);
}

export async function POST(req: Request) {
  return runSync(req);
}
