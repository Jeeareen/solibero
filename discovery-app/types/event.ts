export type EventSource = 'live' | 'ticketmaster' | 'community';

export type EventCategory =
  | 'Concerts & Music'
  | 'Theatre & Comedy'
  | 'Sports'
  | 'Attractions & Arts'
  | 'Food & Nightlife'
  | 'Social & Networking';

export const EVENT_CATEGORIES: EventCategory[] = [
  'Concerts & Music',
  'Theatre & Comedy',
  'Sports',
  'Attractions & Arts',
  'Food & Nightlife',
  'Social & Networking',
];

const LEGACY_CATEGORY_MAP: Record<string, EventCategory> = {
  Music: 'Concerts & Music',
  'Concerts & Music': 'Concerts & Music',
  'Theatre & Comedy': 'Theatre & Comedy',
  Sports: 'Sports',
  'Sports & Outdoors': 'Sports',
  'Arts & Culture': 'Attractions & Arts',
  'Attractions & Arts': 'Attractions & Arts',
  'Food & Drink': 'Food & Nightlife',
  'Food & Nightlife': 'Food & Nightlife',
  'Tech & Networking': 'Social & Networking',
  Social: 'Social & Networking',
  'Social & Networking': 'Social & Networking',
};

export function normalizeEventCategory(raw?: string | null): EventCategory {
  if (!raw) return 'Social & Networking';
  const trimmed = raw.trim();
  return LEGACY_CATEGORY_MAP[trimmed] || 'Social & Networking';
}

export interface AppEvent {
  id: string;
  source: EventSource;
  title: string;
  description: string;
  /** ISO 8601 date-time string */
  date: string;
  venue: string;
  city: string;
  coordinates: {
    lat: number;
    lng: number;
  };
  category: EventCategory;
  imageUrl?: string;
  url?: string;
  hostId?: string;
  hostName?: string;
  attendees: string[];
  attendeeNames?: Record<string, string>;
  createdAt?: string;
}

export interface EventRecommendation {
  id: string;
  reason: string;
}
