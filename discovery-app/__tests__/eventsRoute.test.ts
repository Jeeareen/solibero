import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET } from '../app/api/events/route';

describe('GET /api/events', () => {
  const originalEnv = process.env.TICKETS_DEV_API_KEY;
  const originalFetch = global.fetch;

  beforeEach(() => {
    process.env.TICKETS_DEV_API_KEY = 'test-key';
  });

  afterEach(() => {
    process.env.TICKETS_DEV_API_KEY = originalEnv;
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('geocodes distinct venues in the same city to separate coordinates', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('https://api.tickets.dev/v1/events')) {
        return new Response(
          JSON.stringify({
            events: [
              {
                name: 'Twist Museum',
                eventDateLocal: '2026-12-10T18:00:00',
                venue: { name: 'Twist Museum', city: 'London' },
                sources: [{ marketplace: 'ticketmaster', eventId: 'ev-1', url: 'https://example.com/1' }],
              },
              {
                name: 'The View from The Shard',
                eventDateLocal: '2026-12-10T19:00:00',
                venue: { name: 'The View from The Shard', city: 'London' },
                sources: [{ marketplace: 'ticketmaster', eventId: 'ev-2', url: 'https://example.com/2' }],
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (url.includes('photon.komoot.io')) {
        const parsed = new URL(url);
        const q = parsed.searchParams.get('q') || '';
        if (q === 'London') {
          return new Response(
            JSON.stringify({
              features: [
                {
                  geometry: { coordinates: [-0.1278, 51.5074] },
                  properties: { countrycode: 'GB' },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (q === 'Twist Museum, London') {
          return new Response(
            JSON.stringify({
              features: [
                {
                  geometry: { coordinates: [-0.1430, 51.5153] },
                  properties: { countrycode: 'GB' },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (q === 'The View from The Shard, London') {
          return new Response(
            JSON.stringify({
              features: [
                {
                  geometry: { coordinates: [-0.0864, 51.5045] },
                  properties: { countrycode: 'GB' },
                },
              ],
            }),
            { status: 200 }
          );
        }
      }

      return new Response(JSON.stringify({ features: [] }), { status: 200 });
    });

    global.fetch = fetchMock as unknown as typeof fetch;

    const res = await GET(new Request('http://localhost/api/events?lat=51.5074&lng=-0.1278'));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.events).toHaveLength(2);
    expect(body.events[0].coordinates).toEqual({ lat: 51.5153, lng: -0.143 });
    expect(body.events[1].coordinates).toEqual({ lat: 51.5045, lng: -0.0864 });
    expect(body.events[0].coordinates).not.toEqual(body.events[1].coordinates);
  });

  it('uses direct venue coordinates when provided and falls back to city when venue geocode is far away', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('https://api.tickets.dev/v1/events')) {
        return new Response(
          JSON.stringify({
            events: [
              {
                name: 'Direct Coords Event',
                venue: { name: 'O2 Arena', city: 'London', latitude: 51.503, longitude: 0.0032 },
                sources: [{ marketplace: 'ticketmaster', eventId: 'ev-direct' }],
              },
              {
                name: 'Ambiguous Venue Event',
                venue: { name: 'Mystery Club', city: 'London' },
                sources: [{ marketplace: 'ticketmaster', eventId: 'ev-fallback' }],
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (url.includes('photon.komoot.io')) {
        const parsed = new URL(url);
        const q = parsed.searchParams.get('q') || '';
        if (q === 'London') {
          return new Response(
            JSON.stringify({
              features: [
                {
                  geometry: { coordinates: [-0.1278, 51.5074] },
                  properties: { countrycode: 'GB' },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (q === 'Mystery Club, London') {
          // Simulate an out-of-country false match (> 100 km away)
          return new Response(
            JSON.stringify({
              features: [
                {
                  geometry: { coordinates: [-73.9857, 40.7484] },
                  properties: { countrycode: 'US' },
                },
              ],
            }),
            { status: 200 }
          );
        }
      }

      return new Response(JSON.stringify({ features: [] }), { status: 200 });
    });

    global.fetch = fetchMock as unknown as typeof fetch;

    const res = await GET(new Request('http://localhost/api/events?lat=51.5074&lng=-0.1278'));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.events).toHaveLength(2);
    expect(body.events[0].coordinates).toEqual({ lat: 51.503, lng: 0.0032 });
    expect(body.events[1].coordinates).toEqual({ lat: 51.5074, lng: -0.1278 });
  });

  it('falls back to Nominatim when Photon fails or only returns a city-center place', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('https://api.tickets.dev/v1/events')) {
        return new Response(
          JSON.stringify({
            events: [
              {
                name: 'Royal Albert Hall Concert',
                venue: { name: 'Royal Albert Hall', city: 'London' },
                sources: [{ marketplace: 'ticketmaster', eventId: 'ev-rah' }],
              },
              {
                name: 'Unresolved Far City Event',
                venue: { name: 'Unknown Hall', city: 'Atlantis' },
                sources: [{ marketplace: 'ticketmaster', eventId: 'ev-atl' }],
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (url.includes('photon.komoot.io')) {
        const parsed = new URL(url);
        const q = parsed.searchParams.get('q') || '';
        if (q === 'Royal Albert Hall, London') {
          // Simulate Photon returning only the city center place
          return new Response(
            JSON.stringify({
              features: [
                {
                  geometry: { coordinates: [-0.1278, 51.5074] },
                  properties: { countrycode: 'GB', osm_key: 'place', osm_value: 'city' },
                },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ features: [] }), { status: 200 });
      }

      if (url.includes('nominatim.openstreetmap.org')) {
        const parsed = new URL(url);
        const q = parsed.searchParams.get('q') || '';
        if (q === 'Royal Albert Hall, London') {
          return new Response(
            JSON.stringify([
              {
                lat: '51.5010',
                lon: '-0.1774',
                address: { country_code: 'gb' },
              },
            ]),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify([]), { status: 200 });
      }

      return new Response(JSON.stringify({}), { status: 200 });
    });

    global.fetch = fetchMock as unknown as typeof fetch;

    const res = await GET(new Request('http://localhost/api/events?lat=51.5074&lng=-0.1278'));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.events).toHaveLength(2);
    expect(body.events[0].coordinates).toEqual({ lat: 51.501, lng: -0.1774 });
    // Ungeocoded event from another city should not be stacked on the viewport's fallbackLat/fallbackLng
    expect(body.events[1].coordinates).toEqual({ lat: 0, lng: 0 });
  });
});
