import { NextResponse } from 'next/server';
import {
  EVENT_CATEGORIES,
  normalizeEventCategory,
  type AppEvent,
  type EventCategory,
} from '../../../types/event';
import {
  readCachedLiveEvents,
  writeCachedLiveEvents,
} from '../../../lib/events/liveEventsCache';

export const maxDuration = 15;

const CDN_CACHE_HEADERS = {
  'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400',
};

const US_STATES = new Set([
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD',
  'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC',
  'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY', 'DC',
]);
const CA_PROVINCES = new Set(['AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT']);

// Hub cities per country for tickets.dev free-text `query` search (tickets.dev does not support a native `country` param)
const COUNTRY_SEARCH_CITIES: Record<string, string[]> = {
  US: ['New York', 'Los Angeles', 'Chicago', 'Miami', 'Las Vegas', 'Boston'],
  GB: ['London', 'Manchester', 'Birmingham', 'Edinburgh', 'Glasgow'],
  UK: ['London', 'Manchester', 'Birmingham', 'Edinburgh', 'Glasgow'],
  AT: ['Vienna', 'Austria', 'Salzburg', 'Graz', 'Linz'],
  DE: ['Berlin', 'Munich', 'Hamburg', 'Cologne', 'Frankfurt'],
  TR: ['Istanbul', 'Ankara', 'Izmir', 'Antalya'],
  FR: ['Paris', 'Lyon', 'Marseille', 'Nice'],
  ES: ['Madrid', 'Barcelona', 'Valencia', 'Seville'],
  IT: ['Rome', 'Milan', 'Florence', 'Naples'],
  NL: ['Amsterdam', 'Rotterdam', 'Utrecht', 'The Hague'],
  CA: ['Toronto', 'Vancouver', 'Montreal', 'Calgary'],
  CH: ['Zurich', 'Geneva', 'Basel', 'Bern'],
  AU: ['Sydney', 'Melbourne', 'Brisbane', 'Perth'],
};

const COUNTRY_NAMES: Record<string, string> = {
  US: 'United States',
  AT: 'Austria',
  DE: 'Germany',
  TR: 'Turkey',
  GB: 'United Kingdom',
  UK: 'United Kingdom',
  FR: 'France',
  ES: 'Spain',
  IT: 'Italy',
  NL: 'Netherlands',
  CA: 'Canada',
  CH: 'Switzerland',
  AU: 'Australia',
};

const REGIONAL_HUBS: Array<{ query: string; country: string; lat: number; lng: number }> = [
  { query: 'Vienna', country: 'AT', lat: 48.2082, lng: 16.3738 },
  { query: 'London', country: 'GB', lat: 51.5074, lng: -0.1278 },
  { query: 'Berlin', country: 'DE', lat: 52.52, lng: 13.405 },
  { query: 'Istanbul', country: 'TR', lat: 41.0082, lng: 28.9784 },
  { query: 'Paris', country: 'FR', lat: 48.8566, lng: 2.3522 },
  { query: 'Madrid', country: 'ES', lat: 40.4168, lng: -3.7038 },
  { query: 'Rome', country: 'IT', lat: 41.9028, lng: 12.4964 },
  { query: 'Amsterdam', country: 'NL', lat: 52.3676, lng: 4.9041 },
  { query: 'New York', country: 'US', lat: 40.7128, lng: -74.006 },
  { query: 'Toronto', country: 'CA', lat: 43.6532, lng: -79.3832 },
];

interface GeocodedPoint {
  lat: number;
  lng: number;
  countryCode?: string;
}

const GEOCODE_HEADERS = {
  'User-Agent': 'SolobertyApp/1.0 (contact@soloberty.app)',
  'Accept-Language': 'en',
};

const cityCoordsCache = new Map<string, GeocodedPoint>();
const venueCoordsCache = new Map<string, GeocodedPoint>();

interface CatalogCacheEntry {
  items: any[];
  seenIds: Set<string>;
  seenSignatures: Set<string>;
  queryIndex: number;
  upstreamPage: number;
  exhausted: boolean;
  expiresAt: number;
}

const catalogCache = new Map<string, CatalogCacheEntry>();
const CATALOG_TTL_MS = 60 * 60 * 1000;

function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.sin(dLng / 2) * Math.sin(dLng / 2) * Math.cos(lat1) * Math.cos(lat2);
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function normalizeCountryCode(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const code = raw.trim().toUpperCase();
  if (!code) return undefined;
  if (code === 'UK') return 'GB';
  if (code.length === 2) return code;
  return undefined;
}

function extractVenueCoordinates(venue: any, item: any): { lat: number; lng: number } | null {
  const candidates: Array<[unknown, unknown]> = [
    [venue?.latitude, venue?.longitude],
    [venue?.lat, venue?.lng],
    [venue?.location?.latitude, venue?.location?.longitude],
    [venue?.location?.lat, venue?.location?.lng],
    [venue?.coordinates?.lat, venue?.coordinates?.lng],
    [item?.latitude, item?.longitude],
    [item?.coordinates?.lat, item?.coordinates?.lng],
  ];

  for (const [rawLat, rawLng] of candidates) {
    if (rawLat == null || rawLng == null) continue;
    const lat = Number(rawLat);
    const lng = Number(rawLng);
    if (
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      !(lat === 0 && lng === 0) &&
      Math.abs(lat) <= 90 &&
      Math.abs(lng) <= 180
    ) {
      return { lat, lng };
    }
  }
  return null;
}

function formatCityParts(venue: any): { cityLabel: string; geocodeCityQuery: string; countryCode?: string } {
  const rawCity = typeof venue?.city === 'string' ? venue.city.trim() : '';
  const rawState = typeof venue?.state === 'string' ? venue.state.trim() : '';
  const stateCode = rawState.toUpperCase();
  const explicitCountry = normalizeCountryCode(venue?.country);
  const inferredFromState = US_STATES.has(stateCode)
    ? 'US'
    : CA_PROVINCES.has(stateCode)
      ? 'CA'
      : undefined;
  const countryCode = explicitCountry || inferredFromState;

  // Deduplicate when tickets.dev repeats city as state (e.g. city: "London", state: "London")
  const distinctState =
    rawState && rawState.toLowerCase() !== rawCity.toLowerCase() ? rawState : '';

  const geocodeCityQuery = [rawCity, distinctState].filter(Boolean).join(', ');
  const displayParts = [rawCity, distinctState];
  if (countryCode && !displayParts.some((p) => p.toUpperCase() === countryCode)) {
    displayParts.push(countryCode);
  }
  const cityLabel = displayParts.filter(Boolean).join(', ');

  return { cityLabel, geocodeCityQuery, countryCode };
}

function buildVenueKey(venue: any): string {
  if (!venue?.name && !venue?.address) return '';
  const { geocodeCityQuery, countryCode } = formatCityParts(venue);
  return [venue?.name, venue?.address, geocodeCityQuery, countryCode]
    .filter(Boolean)
    .join(', ')
    .trim()
    .toLowerCase();
}

function cleanVenueNameForGeocode(name: string, city?: string): string {
  let cleaned = name.trim();
  if (city) {
    const escapedCity = city.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    cleaned = cleaned.replace(new RegExp(`\\s*[-–—]\\s*${escapedCity}$`, 'i'), '').trim();
  }
  return cleaned || name.trim();
}

async function geocodeWithArcgis(query: string): Promise<(GeocodedPoint & { isCityLike?: boolean }) | null> {
  try {
    const res = await fetch(
      `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?f=json&maxLocations=1&outFields=Addr_type,Country&singleLine=${encodeURIComponent(query)}`,
      {
        headers: GEOCODE_HEADERS,
        signal: AbortSignal.timeout(2500),
        next: { revalidate: 86400 },
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const candidate = Array.isArray(data?.candidates) ? data.candidates[0] : null;
    if (!candidate?.location) return null;
    const lat = Number(candidate.location.y);
    const lng = Number(candidate.location.x);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    const addrType = String(candidate.attributes?.Addr_type || '').toLowerCase();
    const isCityLike = ['locality', 'subadmin', 'admin', 'postal'].includes(addrType);
    return { lat, lng, isCityLike };
  } catch {
    return null;
  }
}

async function geocodeWithPhoton(
  query: string,
  bias?: { lat: number; lng: number }
): Promise<(GeocodedPoint & { isCityLike?: boolean }) | null> {
  try {
    const biasParams =
      bias && Number.isFinite(bias.lat) && Number.isFinite(bias.lng)
        ? `&lat=${bias.lat}&lon=${bias.lng}`
        : '';
    const res = await fetch(
      `https://photon.komoot.io/api/?q=${encodeURIComponent(query)}&limit=1${biasParams}`,
      {
        headers: GEOCODE_HEADERS,
        signal: AbortSignal.timeout(2000),
        next: { revalidate: 86400 },
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const feature = data?.features?.[0];
    const coords = feature?.geometry?.coordinates;
    if (Array.isArray(coords) && coords.length >= 2) {
      const countryCode = normalizeCountryCode(feature?.properties?.countrycode);
      const osmKey = String(feature?.properties?.osm_key || '').toLowerCase();
      const osmValue = String(feature?.properties?.osm_value || '').toLowerCase();
      const isCityLike =
        osmKey === 'place' &&
        ['city', 'town', 'village', 'county', 'state', 'country'].includes(osmValue);
      const lat = Number(coords[1]);
      const lng = Number(coords[0]);
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        return { lat, lng, countryCode, isCityLike };
      }
    }
  } catch {
    // Ignore timeout/network errors so fallback geocoder can run
  }
  return null;
}

async function geocodeWithNominatim(
  query: string,
  countryCode?: string
): Promise<GeocodedPoint | null> {
  try {
    const ccParam =
      countryCode && /^[A-Z]{2}$/.test(countryCode)
        ? `&countrycodes=${countryCode.toLowerCase()}`
        : '';
    const res = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=1&q=${encodeURIComponent(query)}${ccParam}`,
      {
        headers: GEOCODE_HEADERS,
        signal: AbortSignal.timeout(2500),
        next: { revalidate: 86400 },
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const first = Array.isArray(data) ? data[0] : null;
    if (!first) return null;
    const lat = Number(first.lat);
    const lng = Number(first.lon);
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      const cc = normalizeCountryCode(first?.address?.country_code);
      return { lat, lng, countryCode: cc };
    }
  } catch {
    // Ignore timeout/network errors
  }
  return null;
}

async function geocodeLocation(
  query: string,
  cache: Map<string, GeocodedPoint>,
  options?: {
    cacheKey?: string;
    bias?: GeocodedPoint;
    countryCode?: string;
    preferPoi?: boolean;
    fallbackQuery?: string;
  }
): Promise<GeocodedPoint | null> {
  const key = (options?.cacheKey || query).trim().toLowerCase();
  if (!key) return null;
  if (cache.has(key)) return cache.get(key)!;

  // 1. For venues/POIs, try ArcGIS World Geocoder first (fast, reliable building-level POI resolution)
  if (options?.preferPoi) {
    const arcgisQuery = options.countryCode
      ? `${query}, ${options.countryCode}`
      : query;
    const arcgisResult = await geocodeWithArcgis(arcgisQuery);
    if (arcgisResult && !arcgisResult.isCityLike) {
      const result: GeocodedPoint = {
        lat: arcgisResult.lat,
        lng: arcgisResult.lng,
        countryCode: options.countryCode || options.bias?.countryCode,
      };
      cache.set(key, result);
      return result;
    }
  }

  // 2. Try Photon (great for cities and OSM POIs)
  const photonResult = await geocodeWithPhoton(query, options?.bias);
  const photonLooksLikeCityCenter =
    Boolean(options?.preferPoi) &&
    Boolean(photonResult) &&
    (Boolean(photonResult?.isCityLike) ||
      (Boolean(options?.bias) && haversineKm(options!.bias!, photonResult!) < 0.05));

  if (photonResult && !photonLooksLikeCityCenter) {
    const result: GeocodedPoint = {
      lat: photonResult.lat,
      lng: photonResult.lng,
      countryCode: photonResult.countryCode || options?.countryCode,
    };
    cache.set(key, result);
    return result;
  }

  // 3. Fallback to Nominatim
  const nominatimResult = await geocodeWithNominatim(
    query,
    options?.countryCode || options?.bias?.countryCode
  );
  if (nominatimResult) {
    cache.set(key, nominatimResult);
    return nominatimResult;
  }

  // 4. Optional secondary query (e.g. street address + postal code)
  if (
    options?.fallbackQuery &&
    options.fallbackQuery.trim().toLowerCase() !== query.trim().toLowerCase()
  ) {
    const addrResult =
      (await geocodeWithArcgis(options.fallbackQuery)) ||
      (await geocodeWithPhoton(options.fallbackQuery, options?.bias)) ||
      (await geocodeWithNominatim(
        options.fallbackQuery,
        options?.countryCode || options?.bias?.countryCode
      ));
    if (addrResult) {
      const result: GeocodedPoint = {
        lat: addrResult.lat,
        lng: addrResult.lng,
        countryCode: addrResult.countryCode || options?.countryCode,
      };
      cache.set(key, result);
      return result;
    }
  }

  if (photonResult) {
    const result: GeocodedPoint = {
      lat: photonResult.lat,
      lng: photonResult.lng,
      countryCode: photonResult.countryCode || options?.countryCode,
    };
    cache.set(key, result);
    return result;
  }

  return null;
}

function inferCategory(name?: string, venueName?: string): EventCategory {
  const n = `${name || ''} ${venueName || ''}`.toLowerCase();

  // Sports
  if (
    /\b(vs\.?|fc|cf|nba|nfl|nhl|mlb|ufc|wwe|snooker|tennis|boxing|martial arts|championship|tournament|cup|league|match|stadium|arena football|grand prix|marathon|racing|golf|cricket|rugby|athletics|hockey|basketball|baseball|soccer|football)\b/.test(
      n
    )
  ) {
    return 'Sports';
  }

  // Theatre & Comedy
  if (
    /\b(theatre|theater|musical|opera|ballet|nutcracker|comedy|stand-up|standup|improv|play|pantomime|west end|broadway|cirque|circus|cabaret|family show|peppa pig|stranger things|playhouse)\b/.test(
      n
    )
  ) {
    return 'Theatre & Comedy';
  }

  // Concerts & Music
  if (
    /\b(concert|tour|music|festival|live|symphony|orchestra|philharmonic|quartet|jazz|rock|pop|hip hop|rap|dj|acoustic|choir|recital|band|singer|club night)\b/.test(
      n
    )
  ) {
    return 'Concerts & Music';
  }

  // Food & Nightlife
  if (
    /\b(food|wine|beer|tasting|feast|dining|dinner|brunch|cocktail|whisky|whiskey|brewery|nightlife|party|rave|supper)\b/.test(
      n
    )
  ) {
    return 'Food & Nightlife';
  }

  // Attractions & Arts
  if (
    /\b(museum|gallery|exhibition|art|arts|frameless|shard|view from|lightroom|illusion|aquarium|zoo|palace|castle|tower|experience|immersive|tour & museo|planetarium|observatory|wax|madame tussauds)\b/.test(
      n
    )
  ) {
    return 'Attractions & Arts';
  }

  // Social & Networking
  if (
    /\b(tech|summit|conference|hackathon|meetup|networking|workshop|talk|lecture|seminar|social)\b/.test(
      n
    )
  ) {
    return 'Social & Networking';
  }

  return 'Attractions & Arts';
}

function findNearestRegionalHub(lat: number, lng: number): string | null {
  let best: { query: string; dist: number } | null = null;
  for (const hub of REGIONAL_HUBS) {
    const dist = haversineKm({ lat, lng }, { lat: hub.lat, lng: hub.lng });
    if (dist <= 350 && (!best || dist < best.dist)) {
      best = { query: hub.query, dist };
    }
  }
  return best ? best.query : null;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const lat = searchParams.get('lat');
  const lng = searchParams.get('lng');
  const keyword = (searchParams.get('keyword') || '').trim().slice(0, 100);
  const rawCategory = (searchParams.get('category') || '').trim();
  const category =
    rawCategory && rawCategory !== 'All'
      ? EVENT_CATEGORIES.includes(rawCategory as EventCategory)
        ? (rawCategory as EventCategory)
        : normalizeEventCategory(rawCategory)
      : '';
  const rawCountry = (searchParams.get('country') || '').trim().toUpperCase();
  const country = rawCountry === 'UK' ? 'GB' : rawCountry;

  const pageParam = parseInt(searchParams.get('page') || '1', 10);
  const pageSizeParam = parseInt(searchParams.get('pageSize') || '20', 10);
  const offsetParam = searchParams.get('offset');
  const limitParam = searchParams.get('limit');

  const page = Number.isFinite(pageParam) && pageParam >= 1 ? pageParam : 1;
  const pageSize =
    Number.isFinite(pageSizeParam) && pageSizeParam >= 1
      ? Math.min(pageSizeParam, 100)
      : 20;

  const sliceStart =
    offsetParam !== null && Number.isFinite(parseInt(offsetParam, 10))
      ? Math.max(0, parseInt(offsetParam, 10))
      : (page - 1) * pageSize;
  const sliceLimit =
    limitParam !== null && Number.isFinite(parseInt(limitParam, 10))
      ? Math.max(0, Math.min(parseInt(limitParam, 10), 100))
      : pageSize;
  const sliceEnd = sliceStart + sliceLimit;

  const apiKey = process.env.TICKETS_DEV_API_KEY;
  const isTestEnv = process.env.NODE_ENV === 'test' || apiKey === 'test-key';
  const bypassCache = searchParams.get('refresh') === '1';

  // 1. Read-through Firestore cache first so 100s/1000s of users share synced events with 0 tickets.dev calls
  if (!isTestEnv && !bypassCache) {
    const cached = await readCachedLiveEvents({
      country,
      category,
      keyword,
      offset: sliceStart,
      limit: sliceLimit,
    });
    if (cached && cached.events.length > 0 && (cached.events.length >= sliceLimit || !cached.hasMore)) {
      return NextResponse.json(
        {
          events: cached.events,
          total: cached.total,
          hasMore: cached.hasMore,
          page,
          pageSize: sliceLimit,
          source: 'firestore-cache',
        },
        { headers: CDN_CACHE_HEADERS }
      );
    }
  }

  if (!apiKey) {
    return NextResponse.json({
      events: [],
      total: 0,
      hasMore: false,
      page,
      pageSize: sliceLimit,
      source: 'tickets.dev',
    });
  }

  try {
    const fallbackLat = lat ? parseFloat(lat) || 0 : 0;
    const fallbackLng = lng ? parseFloat(lng) || 0 : 0;
    const hasFallbackCoords = Boolean(lat && lng) && !(fallbackLat === 0 && fallbackLng === 0);

    // Determine ordered search queries for tickets.dev
    let searchQueries: string[] = [];
    if (country) {
      const hubs = COUNTRY_SEARCH_CITIES[country] || [COUNTRY_NAMES[country] || country];
      searchQueries = keyword ? hubs.map((city) => `${keyword} ${city}`) : hubs;
    } else if (keyword) {
      searchQueries = [keyword];
    } else if (hasFallbackCoords) {
      const nearbyHub = findNearestRegionalHub(fallbackLat, fallbackLng);
      searchQueries = nearbyHub ? [nearbyHub, ''] : [''];
    } else {
      searchQueries = [''];
    }

    const cacheKey = `${country}|${category}|${keyword}|${searchQueries.join(',')}`;
    const now = Date.now();
    let entry = !isTestEnv ? catalogCache.get(cacheKey) : undefined;

    if (!entry || now > entry.expiresAt) {
      entry = {
        items: [],
        seenIds: new Set<string>(),
        seenSignatures: new Set<string>(),
        queryIndex: 0,
        upstreamPage: 1,
        exhausted: false,
        expiresAt: now + CATALOG_TTL_MS,
      };
      if (!isTestEnv) {
        catalogCache.set(cacheKey, entry);
      }
    }

    // Collect enough unique events to serve [sliceStart, sliceEnd) plus at least 1 extra to compute hasMore
    const targetCount = sliceEnd + 1;
    let upstreamFetches = 0;
    let rateLimited = false;
    const MAX_UPSTREAM_FETCHES = 2;

    while (
      entry.items.length < targetCount &&
      !entry.exhausted &&
      upstreamFetches < MAX_UPSTREAM_FETCHES
    ) {
      if (entry.queryIndex >= searchQueries.length) {
        entry.exhausted = true;
        break;
      }

      const currentQuery = searchQueries[entry.queryIndex];
      const params = new URLSearchParams({
        pageSize: '40',
        page: String(entry.upstreamPage),
      });
      if (currentQuery) {
        params.set('query', currentQuery);
      }

      upstreamFetches += 1;
      const res = await fetch(
        `https://api.tickets.dev/v1/events?${params.toString()}`,
        {
          headers: { 'x-api-key': apiKey },
          next: { revalidate: 3600 },
        }
      );

      if (!res.ok) {
        console.warn(`[Events API] tickets.dev responded ${res.status}`);
        if (res.status === 429) {
          rateLimited = true;
          break;
        }
        entry.queryIndex += 1;
        entry.upstreamPage = 1;
        continue;
      }

      const data = await res.json();
      const rawEvents = Array.isArray(data?.events) ? data.events : [];

      for (const item of rawEvents) {
        const title = String(item?.name || '').trim();
        if (!title) continue;
        // Skip parking-only passes
        if (/^parking\s+(pass|passes|only)/i.test(title)) continue;

        const venue = item?.venue;
        const { countryCode: venueCountry } = formatCityParts(venue);

        // Fast country filtering using venue.country / state code
        if (country && venueCountry && venueCountry !== country) {
          continue;
        }

        const mappedCategory = inferCategory(title, venue?.name);
        if (category && mappedCategory !== category) {
          continue;
        }

        const sources = Array.isArray(item?.sources) ? item.sources : [];
        const primarySource = sources[0];
        const eventId = `td-${item?.id || primarySource?.eventId || `${entry.items.length}-${title.slice(0, 20)}`}`;
        const signature = `${title.toLowerCase()}|${String(venue?.name || '').toLowerCase()}|${String(venue?.city || '').toLowerCase()}`;

        if (entry.seenIds.has(eventId) || entry.seenSignatures.has(signature)) {
          continue;
        }

        entry.seenIds.add(eventId);
        entry.seenSignatures.add(signature);
        entry.items.push({
          ...item,
          __resolvedId: eventId,
          __mappedCategory: mappedCategory,
        });
      }

      const hasMoreUpstream = Boolean(data?.hasMore) && rawEvents.length > 0 && entry.upstreamPage < 5;
      if (hasMoreUpstream && entry.items.length < targetCount) {
        entry.upstreamPage += 1;
      } else {
        entry.queryIndex += 1;
        entry.upstreamPage = 1;
      }
    }

    const pageItems = entry.items.slice(sliceStart, sliceEnd);
    const hasMore = entry.items.length > sliceEnd || !entry.exhausted;

    // Geocode ONLY the current page's unique cities & venues (fast: <= 20 events on Discover)
    const geocodeDeadline = Date.now() + 9000;

    // 1. Geocode unique uncached cities in this page slice
    const uniqueCityQueries = Array.from(
      new Set(
        pageItems
          .map((item: any) => formatCityParts(item?.venue).geocodeCityQuery)
          .filter((q: string) => q && !cityCoordsCache.has(q.toLowerCase()))
      )
    ) as string[];

    for (let i = 0; i < uniqueCityQueries.length; i += 8) {
      if (Date.now() > geocodeDeadline) break;
      await Promise.all(
        uniqueCityQueries.slice(i, i + 8).map((q) => geocodeLocation(q, cityCoordsCache))
      );
    }

    // 2. Geocode unique uncached venues in this page slice (with city bias + ArcGIS/Photon/Nominatim)
    interface VenueJob {
      cacheKey: string;
      query: string;
      fallbackQuery?: string;
      bias?: GeocodedPoint;
      countryCode?: string;
    }

    const venueJobs = new Map<string, VenueJob>();
    for (const item of pageItems) {
      const venue = item?.venue;
      if (extractVenueCoordinates(venue, item)) continue;
      const venueKey = buildVenueKey(venue);
      if (!venueKey || venueCoordsCache.has(venueKey) || venueJobs.has(venueKey)) continue;

      const { geocodeCityQuery, countryCode } = formatCityParts(venue);
      const cityBias = geocodeCityQuery
        ? cityCoordsCache.get(geocodeCityQuery.toLowerCase())
        : undefined;
      const cleanedVenueName = venue?.name
        ? cleanVenueNameForGeocode(String(venue.name), venue?.city)
        : '';
      const primaryQuery = [cleanedVenueName, geocodeCityQuery].filter(Boolean).join(', ');
      const addressQuery = [venue?.address, geocodeCityQuery, venue?.postalCode]
        .filter(Boolean)
        .join(', ');
      const query = primaryQuery || addressQuery;
      if (!query) continue;

      venueJobs.set(venueKey, {
        cacheKey: venueKey,
        query,
        fallbackQuery: addressQuery || undefined,
        bias: cityBias,
        countryCode: countryCode || cityBias?.countryCode,
      });
    }

    const venueEntries = Array.from(venueJobs.values());
    for (let i = 0; i < venueEntries.length; i += 8) {
      if (Date.now() > geocodeDeadline) break;
      await Promise.all(
        venueEntries.slice(i, i + 8).map((job) =>
          geocodeLocation(job.query, venueCoordsCache, {
            cacheKey: job.cacheKey,
            bias: job.bias,
            countryCode: job.countryCode,
            preferPoi: true,
            fallbackQuery: job.fallbackQuery,
          })
        )
      );
    }

    const normalized: AppEvent[] = [];
    pageItems.forEach((item: any, idx: number) => {
      const venue = item?.venue;
      const mappedCategory: EventCategory =
        item.__mappedCategory || inferCategory(item?.name, venue?.name);

      const sources = Array.isArray(item?.sources) ? item.sources : [];
      const primarySource = sources[0];

      const { cityLabel, geocodeCityQuery, countryCode } = formatCityParts(venue);
      const cityGeocoded = geocodeCityQuery
        ? cityCoordsCache.get(geocodeCityQuery.toLowerCase())
        : undefined;
      const inferredCountry = countryCode || cityGeocoded?.countryCode;

      if (country && (!inferredCountry || inferredCountry !== country)) {
        return;
      }

      const directCoords = extractVenueCoordinates(venue, item);
      const venueKey = buildVenueKey(venue);
      const venueGeocoded = venueKey ? venueCoordsCache.get(venueKey) : undefined;
      const validVenueCoords =
        venueGeocoded &&
        (!cityGeocoded ||
          ((!venueGeocoded.countryCode ||
            !cityGeocoded.countryCode ||
            venueGeocoded.countryCode === cityGeocoded.countryCode) &&
            haversineKm(cityGeocoded, venueGeocoded) <= 100))
          ? { lat: venueGeocoded.lat, lng: venueGeocoded.lng }
          : null;

      const resolvedCoords =
        directCoords ||
        validVenueCoords ||
        (cityGeocoded
          ? { lat: cityGeocoded.lat, lng: cityGeocoded.lng }
          : cityLabel
            ? { lat: 0, lng: 0 }
            : { lat: fallbackLat, lng: fallbackLng });

      normalized.push({
        id: item.__resolvedId || `td-${item?.id || primarySource?.eventId || idx}`,
        source: 'live',
        title: item?.name || 'Untitled Event',
        description: `${mappedCategory} event at ${venue?.name || 'local venue'}.`,
        date: item?.eventDateLocal || item?.eventDateUtc || new Date().toISOString(),
        venue: venue?.name || 'Local Venue',
        city: cityLabel || 'Nearby',
        coordinates: resolvedCoords,
        category: mappedCategory,
        url: primarySource?.url,
        attendees: [],
      });
    });

    // Persist freshly geocoded events into Firestore so subsequent users don't burn tickets.dev quota
    if (!isTestEnv && normalized.length > 0) {
      await writeCachedLiveEvents(normalized, country || 'ALL', {
        markSynced: !category && !keyword && sliceStart === 0 && normalized.length >= 10,
      });
    }

    // If tickets.dev hit its daily quota, serve stale Firestore snapshot rather than an empty list
    if (!isTestEnv && rateLimited && normalized.length === 0) {
      const stale = await readCachedLiveEvents({
        country,
        category,
        keyword,
        offset: sliceStart,
        limit: sliceLimit,
        allowStale: true,
      });
      if (stale && stale.events.length > 0) {
        return NextResponse.json(
          {
            events: stale.events,
            total: stale.total,
            hasMore: stale.hasMore,
            rateLimited: true,
            page,
            pageSize: sliceLimit,
            source: 'firestore-cache-stale',
          },
          { headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=3600' } }
        );
      }
    }

    return NextResponse.json(
      {
        events: normalized,
        total: entry.items.length,
        hasMore: rateLimited ? false : hasMore,
        rateLimited,
        page,
        pageSize: sliceLimit,
        source: 'tickets.dev',
      },
      {
        headers: rateLimited
          ? { 'Cache-Control': 'public, s-maxage=60' }
          : CDN_CACHE_HEADERS,
      }
    );
  } catch (err) {
    console.error('[Events API Error]:', err);
    return NextResponse.json({
      events: [],
      total: 0,
      hasMore: false,
      page,
      pageSize: sliceLimit,
      source: 'tickets.dev',
    });
  }
}
