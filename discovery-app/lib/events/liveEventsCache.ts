import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { normalizeEventCategory, type AppEvent, type EventCategory } from '../../types/event';

const CACHED_EVENTS_COLLECTION = 'cached_live_events';
const CACHED_META_COLLECTION = 'cached_live_events_meta';

/** How long a country's synced snapshot is considered fresh (12 hours) */
export const FIRESTORE_CACHE_FRESH_MS = 12 * 60 * 60 * 1000;

/** Short in-process read cache to avoid repeated Firestore reads under burst traffic (2 minutes) */
const MEMORY_READ_TTL_MS = 2 * 60 * 1000;

interface MemoryCountrySnapshot {
  events: AppEvent[];
  syncedAtMs: number;
  fetchedAtMs: number;
}

const memorySnapshotCache = new Map<string, MemoryCountrySnapshot>();

function getAdminDb() {
  if (process.env.NODE_ENV === 'test') return null;
  const serviceAccountKey = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (!serviceAccountKey) return null;

  try {
    if (!getApps().length) {
      const serviceAccount = JSON.parse(serviceAccountKey);
      if (typeof serviceAccount.private_key === 'string') {
        serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
      }
      initializeApp({
        credential: cert(serviceAccount),
      });
    }
    return getFirestore();
  } catch (err) {
    console.warn('[LiveEventsCache] Could not initialize Firestore Admin:', err);
    return null;
  }
}

export interface ReadCacheOptions {
  country?: string;
  category?: EventCategory | '';
  keyword?: string;
  offset: number;
  limit: number;
  allowStale?: boolean;
}

export interface ReadCacheResult {
  events: AppEvent[];
  total: number;
  hasMore: boolean;
  isFresh: boolean;
  syncedAtMs: number;
}

function docToAppEvent(id: string, data: Record<string, any>): AppEvent | null {
  if (!data?.title || !data?.coordinates) return null;
  const lat = Number(data.coordinates.lat);
  const lng = Number(data.coordinates.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  return {
    id,
    source: 'live',
    title: String(data.title),
    description: String(data.description || ''),
    date: typeof data.date === 'string' ? data.date : new Date().toISOString(),
    venue: String(data.venue || 'Local Venue'),
    city: String(data.city || 'Nearby'),
    coordinates: { lat, lng },
    category: normalizeEventCategory(data.category),
    imageUrl: typeof data.imageUrl === 'string' && data.imageUrl ? data.imageUrl : undefined,
    url: typeof data.url === 'string' && data.url ? data.url : undefined,
    attendees: [],
  };
}

/**
 * Reads cached live events from Firestore (with a 2-minute in-memory read mirror).
 * Uses single-field queries only so no custom Firestore composite indexes are required.
 */
export async function readCachedLiveEvents(
  options: ReadCacheOptions
): Promise<ReadCacheResult | null> {
  const db = getAdminDb();
  if (!db) return null;

  const countryKey = (options.country || 'ALL').trim().toUpperCase();
  const now = Date.now();
  const cutoffMs = now - 12 * 60 * 60 * 1000;

  try {
    let snapshot = memorySnapshotCache.get(countryKey);

    if (!snapshot || now - snapshot.fetchedAtMs > MEMORY_READ_TTL_MS) {
      const metaSnap = await db.collection(CACHED_META_COLLECTION).doc(countryKey).get();
      const metaData = metaSnap.exists ? metaSnap.data() : null;
      const syncedAtMs =
        typeof metaData?.syncedAtMs === 'number'
          ? metaData.syncedAtMs
          : typeof metaData?.syncedAt === 'string'
            ? Date.parse(metaData.syncedAt) || 0
            : 0;

      const queryRef =
        countryKey === 'ALL'
          ? db.collection(CACHED_EVENTS_COLLECTION).limit(400)
          : db
              .collection(CACHED_EVENTS_COLLECTION)
              .where('countryCode', '==', countryKey)
              .limit(300);

      const snap = await queryRef.get();
      const loaded: AppEvent[] = [];

      snap.forEach((docSnap) => {
        const ev = docToAppEvent(docSnap.id, docSnap.data());
        if (!ev) return;
        const evTime = Date.parse(ev.date);
        if (Number.isFinite(evTime) && evTime < cutoffMs) return;
        loaded.push(ev);
      });

      loaded.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));

      snapshot = {
        events: loaded,
        syncedAtMs,
        fetchedAtMs: now,
      };
      memorySnapshotCache.set(countryKey, snapshot);
    }

    if (snapshot.events.length === 0) return null;

    const isFresh =
      snapshot.syncedAtMs > 0 && now - snapshot.syncedAtMs <= FIRESTORE_CACHE_FRESH_MS;

    if (!isFresh && !options.allowStale) {
      return null;
    }

    const lowerKeyword = (options.keyword || '').trim().toLowerCase();
    const filtered = snapshot.events.filter((ev) => {
      if (options.category && ev.category !== options.category) return false;
      if (lowerKeyword) {
        const hay = `${ev.title} ${ev.venue} ${ev.city} ${ev.description}`.toLowerCase();
        if (!hay.includes(lowerKeyword)) return false;
      }
      return true;
    });

    const slice = filtered.slice(options.offset, options.offset + options.limit);
    return {
      events: slice,
      total: filtered.length,
      hasMore: filtered.length > options.offset + options.limit,
      isFresh,
      syncedAtMs: snapshot.syncedAtMs,
    };
  } catch (err) {
    console.warn('[LiveEventsCache] Read failed:', err);
    return null;
  }
}

/**
 * Persists geocoded live events into Firestore so subsequent users read from Firestore
 * instead of consuming tickets.dev daily quota or re-geocoding venues.
 */
export async function writeCachedLiveEvents(
  events: AppEvent[],
  countryKey: string,
  options?: { markSynced?: boolean }
): Promise<number> {
  const db = getAdminDb();
  if (!db || events.length === 0) return 0;

  const normalizedKey = (countryKey || 'ALL').trim().toUpperCase();
  const now = Date.now();
  const syncedAt = new Date(now).toISOString();

  try {
    // Firestore batch limit is 500 writes
    const CHUNK_SIZE = 400;
    for (let i = 0; i < events.length; i += CHUNK_SIZE) {
      const chunk = events.slice(i, i + CHUNK_SIZE);
      const batch = db.batch();
      for (const ev of chunk) {
        const extractedCountry =
          normalizedKey !== 'ALL'
            ? normalizedKey
            : (ev.city.split(',').pop() || '').trim().toUpperCase();
        const countryCode = /^[A-Z]{2}$/.test(extractedCountry) ? extractedCountry : 'OTHER';
        const ref = db.collection(CACHED_EVENTS_COLLECTION).doc(ev.id);
        batch.set(
          ref,
          {
            source: 'live',
            title: ev.title,
            description: ev.description,
            date: ev.date,
            venue: ev.venue,
            city: ev.city,
            countryCode,
            coordinates: ev.coordinates,
            category: ev.category,
            ...(ev.imageUrl ? { imageUrl: ev.imageUrl } : {}),
            ...(ev.url ? { url: ev.url } : {}),
            syncedAt,
            syncedAtMs: now,
          },
          { merge: true }
        );
      }
      await batch.commit();
    }

    if (options?.markSynced) {
      await db
        .collection(CACHED_META_COLLECTION)
        .doc(normalizedKey)
        .set(
          {
            countryCode: normalizedKey,
            syncedAt,
            syncedAtMs: now,
            count: events.length,
          },
          { merge: true }
        );
    }

    // Invalidate in-memory read mirror so fresh writes are immediately visible
    memorySnapshotCache.delete(normalizedKey);
    memorySnapshotCache.delete('ALL');

    return events.length;
  } catch (err) {
    console.warn('[LiveEventsCache] Write failed:', err);
    return 0;
  }
}

/**
 * Deletes past cached live events (> 24 hours old) to keep Firestore tidy.
 */
export async function pruneExpiredCachedLiveEvents(): Promise<number> {
  const db = getAdminDb();
  if (!db) return 0;

  try {
    const cutoffIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const snap = await db
      .collection(CACHED_EVENTS_COLLECTION)
      .where('date', '<', cutoffIso)
      .limit(400)
      .get();

    if (snap.empty) return 0;
    const batch = db.batch();
    snap.forEach((docSnap) => batch.delete(docSnap.ref));
    await batch.commit();
    return snap.size;
  } catch (err) {
    console.warn('[LiveEventsCache] Prune failed:', err);
    return 0;
  }
}
