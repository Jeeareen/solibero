'use client';

import React, { useEffect, useState, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { motion, AnimatePresence } from 'motion/react';
import {
  Plus,
  Sparkles,
  Search,
  Loader2,
  X,
  Compass,
  Calendar,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  MapPin,
  Share2,
} from 'lucide-react';
import { useAuth } from '../../lib/hooks/useAuth';
import {
  EVENT_CATEGORIES,
  type AppEvent,
  type EventCategory,
  type EventRecommendation,
} from '../../types/event';
import {
  fetchCommunityEvents,
  toggleEventRsvp,
  deleteCommunityEvent,
} from '../../lib/events/firestoreEvents';
import { EventCard } from './EventCard';

const CreateEventModal = dynamic(
  () => import('./CreateEventModal').then((mod) => mod.CreateEventModal),
  { ssr: false }
);

const ShareEventModal = dynamic(
  () => import('./ShareEventModal').then((mod) => mod.ShareEventModal),
  { ssr: false }
);

import { COUNTRY_CENTERS, extractCountryCode } from '../../lib/mapUtils';

const DEFAULT_COORDS = { lat: 48.2082, lng: 16.3738 };
const EVENTS_PER_PAGE = 20;

const COUNTRY_OPTIONS = ['All', 'US', 'AT', 'DE', 'TR', 'GB', 'FR', 'ES', 'IT', 'NL', 'CA'] as const;

const COUNTRY_KEYWORDS: Record<string, string[]> = {
  AT: ['austria', 'österreich', 'vienna', 'wien', 'salzburg', 'graz', 'linz', 'innsbruck'],
  DE: ['germany', 'deutschland', 'berlin', 'munich', 'münchen', 'hamburg', 'cologne', 'köln', 'frankfurt'],
  GB: ['united kingdom', 'uk', 'england', 'scotland', 'wales', 'london', 'manchester', 'birmingham', 'edinburgh', 'glasgow'],
  US: ['united states', 'usa', 'new york', 'los angeles', 'chicago', 'miami', 'las vegas', 'boston', 'san francisco', 'austin'],
  TR: ['turkey', 'türkiye', 'istanbul', 'ankara', 'izmir', 'antalya'],
  FR: ['france', 'paris', 'lyon', 'marseille', 'nice', 'toulouse'],
  ES: ['spain', 'españa', 'madrid', 'barcelona', 'valencia', 'seville', 'bilbao'],
  IT: ['italy', 'italia', 'rome', 'roma', 'milan', 'milano', 'florence', 'naples'],
  NL: ['netherlands', 'holland', 'amsterdam', 'rotterdam', 'utrecht', 'the hague'],
  CA: ['canada', 'toronto', 'vancouver', 'montreal', 'calgary', 'ottawa'],
};

function matchesEventCountry(ev: AppEvent, countryCode: string): boolean {
  const target = countryCode.trim().toUpperCase() === 'UK' ? 'GB' : countryCode.trim().toUpperCase();
  if (!target) return true;

  const extracted = extractCountryCode(ev.city || '');
  const normalizedExtracted = extracted === 'UK' ? 'GB' : extracted;
  if (normalizedExtracted === target) return true;

  const lowerCity = (ev.city || '').toLowerCase();
  const keywords = COUNTRY_KEYWORDS[target] || [];
  if (keywords.some((kw) => lowerCity.includes(kw))) return true;

  // Coordinate fallback: match if event coordinates are within the target country's region
  const center = COUNTRY_CENTERS[target];
  if (center && ev.coordinates && (ev.coordinates.lat !== 0 || ev.coordinates.lng !== 0)) {
    const maxKm = target === 'US' || target === 'CA' || target === 'AU' ? 2600 : 550;
    const dist = distanceKm(ev.coordinates, center);
    if (dist <= maxKm) return true;
  }

  return false;
}

function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  if ((a.lat === 0 && a.lng === 0) || (b.lat === 0 && b.lng === 0)) return Number.POSITIVE_INFINITY;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

interface EventsDiscoveryClientProps {
  initialEvents?: AppEvent[];
  initialCommunityEvents?: AppEvent[];
}

export const EventsDiscoveryClient: React.FC<EventsDiscoveryClientProps> = ({
  initialEvents = [],
  initialCommunityEvents = [],
}) => {
  const { user } = useAuth();
  const router = useRouter();
  const [focusedEventId, setFocusedEventId] = useState<string | null>(null);
  const [focusedFrom, setFocusedFrom] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    setFocusedEventId(params.get('eventId'));
    setFocusedFrom(params.get('from'));
  }, []);
  const [liveEvents, setLiveEvents] = useState<AppEvent[]>(initialEvents);
  const [liveTotal, setLiveTotal] = useState<number>(initialEvents.length);
  const [hasMoreLive, setHasMoreLive] = useState<boolean>(false);
  const [communityEvents, setCommunityEvents] = useState<AppEvent[]>(initialCommunityEvents);
  const [loading, setLoading] = useState(
    initialEvents.length === 0 && initialCommunityEvents.length === 0
  );
  const [userCoords, setUserCoords] = useState(DEFAULT_COORDS);
  const [userCity, setUserCity] = useState<string>('');
  const [userInterests, setUserInterests] = useState<string[]>([]);

  // Filters & Pagination
  const [selectedCategory, setSelectedCategory] = useState<'All' | EventCategory>('All');
  const [selectedSource, setSelectedSource] = useState<
    'all' | 'community' | 'live' | 'mine'
  >('all');
  const [selectedCountry, setSelectedCountry] = useState<string>('');
  const [showCountryPicker, setShowCountryPicker] = useState(false);
  const [showCategoryPicker, setShowCategoryPicker] = useState(false);
  const filterDropdownsRef = useRef<HTMLDivElement>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [loadingMsgIdx, setLoadingMsgIdx] = useState(0);

  // Close Country / Category dropdowns on outside click or Escape
  useEffect(() => {
    if (!showCountryPicker && !showCategoryPicker) return;
    const handleOutside = (e: MouseEvent) => {
      if (filterDropdownsRef.current && !filterDropdownsRef.current.contains(e.target as Node)) {
        setShowCountryPicker(false);
        setShowCategoryPicker(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowCountryPicker(false);
        setShowCategoryPicker(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [showCountryPicker, showCategoryPicker]);

  // Cycle status text while events are loading
  useEffect(() => {
    if (!loading) {
      setLoadingMsgIdx(0);
      return;
    }
    const interval = setInterval(() => {
      setLoadingMsgIdx((prev) => (prev + 1) % 5);
    }, 1600);
    return () => clearInterval(interval);
  }, [loading]);

  // Fetch community events once on mount
  useEffect(() => {
    let active = true;
    fetchCommunityEvents().then((commList) => {
      if (active) setCommunityEvents(commList);
    });
    return () => {
      active = false;
    };
  }, []);

  // One-time Discover Events tips modal for unlogged visitors (matches Feed & Map tips)
  const [showDiscoverTips, setShowDiscoverTips] = useState(false);

  useEffect(() => {
    if (user) {
      setShowDiscoverTips(false);
      return;
    }
    try {
      const seen = localStorage.getItem('soloberty_discover_intro_seen') === '1';
      if (!seen) setShowDiscoverTips(true);
    } catch {
      // ignore storage errors
    }
  }, [user]);

  const dismissDiscoverTips = () => {
    setShowDiscoverTips(false);
    try {
      localStorage.setItem('soloberty_discover_intro_seen', '1');
    } catch {
      // ignore storage errors
    }
  };

  // Create / Edit / Delete / Share modal state
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<AppEvent | null>(null);
  const [sharingEvent, setSharingEvent] = useState<AppEvent | null>(null);
  const [rsvpBusyId, setRsvpBusyId] = useState<string | null>(null);
  const [deleteBusyId, setDeleteBusyId] = useState<string | null>(null);

  // AI Event Finder state
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiSummary, setAiSummary] = useState<string | null>(null);
  const [aiRecommendations, setAiRecommendations] = useState<EventRecommendation[]>([]);
  const [aiError, setAiError] = useState<string | null>(null);

  // Load user coordinates & interests if signed in
  useEffect(() => {
    if (!user?.uid) return;
    let active = true;
    (async () => {
      try {
        const [{ doc, getDoc }, { db }] = await Promise.all([
          import('firebase/firestore'),
          import('../../lib/firebase/config'),
        ]);
        const snap = await getDoc(doc(db, 'users', user.uid));
        if (!active || !snap.exists()) return;
        const data = snap.data();
        if (data?.location?.coordinates?.lat && data?.location?.coordinates?.lng) {
          setUserCoords(data.location.coordinates);
        }
        if (typeof data?.location?.city === 'string') {
          setUserCity(data.location.city);
        }
        if (Array.isArray(data?.interests)) {
          setUserInterests(data.interests);
        }
      } catch {
        // ignore profile read errors
      }
    })();
    return () => {
      active = false;
    };
  }, [user?.uid]);

  const activeCountryCode = selectedCountry.trim().toUpperCase();

  // Filter community events by active country, category, and source
  const filteredCommunityEvents = useMemo(() => {
    return communityEvents
      .filter((ev) => {
        if (selectedCategory !== 'All' && ev.category !== selectedCategory) return false;
        if (selectedSource === 'mine') {
          return Boolean(user?.uid && ev.hostId === user.uid);
        }
        if (selectedSource === 'live') return false;
        if (activeCountryCode && !matchesEventCountry(ev, activeCountryCode)) {
          return false;
        }
        return true;
      })
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
  }, [communityEvents, selectedCategory, selectedSource, activeCountryCode, user?.uid]);

  // Compute how many live events to fetch for the current page (20 total events per page)
  const pageStart = (currentPage - 1) * EVENTS_PER_PAGE;
  const pageEnd = pageStart + EVENTS_PER_PAGE;
  const communitySliceForPage = useMemo(() => {
    if (selectedSource === 'live') return [];
    return filteredCommunityEvents.slice(pageStart, pageEnd);
  }, [filteredCommunityEvents, selectedSource, pageStart, pageEnd]);

  const liveOffsetForPage =
    selectedSource === 'live'
      ? pageStart
      : Math.max(0, pageStart - filteredCommunityEvents.length);
  const liveLimitForPage =
    selectedSource === 'community' || selectedSource === 'mine'
      ? 0
      : selectedSource === 'live'
        ? EVENTS_PER_PAGE
        : Math.max(0, EVENTS_PER_PAGE - communitySliceForPage.length);

  // Fetch paginated live events from /api/events whenever filters or page change
  useEffect(() => {
    if (liveLimitForPage <= 0) {
      setLiveEvents([]);
      setLiveTotal(0);
      setHasMoreLive(false);
      setLoading(false);
      return;
    }

    let active = true;
    async function loadLivePage() {
      setLoading(true);
      try {
        const params = new URLSearchParams({
          offset: String(liveOffsetForPage),
          limit: String(liveLimitForPage),
          page: String(currentPage),
          pageSize: String(EVENTS_PER_PAGE),
        });
        if (activeCountryCode) {
          params.set('country', activeCountryCode);
        }
        if (selectedCategory !== 'All') {
          params.set('category', selectedCategory);
        }
        const res = await fetch(`/api/events?${params.toString()}`)
          .then((r) => (r.ok ? r.json() : { events: [], total: 0, hasMore: false }))
          .catch(() => ({ events: [], total: 0, hasMore: false }));
        if (!active) return;
        setLiveEvents(Array.isArray(res?.events) ? res.events : []);
        setLiveTotal(typeof res?.total === 'number' ? res.total : 0);
        setHasMoreLive(Boolean(res?.hasMore));
      } finally {
        if (active) setLoading(false);
      }
    }
    loadLivePage();
    return () => {
      active = false;
    };
  }, [
    activeCountryCode,
    selectedCategory,
    selectedSource,
    currentPage,
    liveOffsetForPage,
    liveLimitForPage,
  ]);

  const allEvents = useMemo(() => {
    return [...filteredCommunityEvents, ...liveEvents];
  }, [filteredCommunityEvents, liveEvents]);

  const aiReasonMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const rec of aiRecommendations) {
      map.set(rec.id, rec.reason);
    }
    return map;
  }, [aiRecommendations]);

  const myEventsCount = useMemo(() => {
    if (!user?.uid) return 0;
    return communityEvents.filter((ev) => ev.hostId === user.uid).length;
  }, [communityEvents, user?.uid]);

  const paginatedEvents = useMemo(() => {
    if (focusedEventId) {
      const focused = [...communityEvents, ...liveEvents].find((ev) => ev.id === focusedEventId);
      if (focused) {
        return [focused];
      }
    }

    let pageList: AppEvent[];
    if (selectedSource === 'community' || selectedSource === 'mine') {
      pageList = communitySliceForPage;
    } else if (selectedSource === 'live') {
      pageList = liveEvents;
    } else {
      pageList = [...communitySliceForPage, ...liveEvents];
    }

    if (aiRecommendations.length > 0) {
      const recIds = new Set(aiRecommendations.map((r) => r.id));
      const matched = pageList.filter((ev) => recIds.has(ev.id));
      if (matched.length > 0) {
        return matched;
      }
    }
    return pageList;
  }, [
    focusedEventId,
    communityEvents,
    liveEvents,
    selectedSource,
    communitySliceForPage,
    aiRecommendations,
  ]);

  // Reset to page 1 when filters or AI results change
  useEffect(() => {
    setCurrentPage(1);
  }, [selectedCategory, selectedSource, selectedCountry, aiRecommendations]);

  const totalKnownEvents =
    selectedSource === 'community' || selectedSource === 'mine'
      ? filteredCommunityEvents.length
      : selectedSource === 'live'
        ? Math.max(liveTotal, liveOffsetForPage + liveEvents.length + (hasMoreLive ? 1 : 0))
        : filteredCommunityEvents.length +
          Math.max(liveTotal, liveOffsetForPage + liveEvents.length + (hasMoreLive ? 1 : 0));

  const totalPages = Math.max(1, Math.ceil(totalKnownEvents / EVENTS_PER_PAGE));
  const safePage = Math.min(currentPage, totalPages);

  const goToPage = (page: number) => {
    const clamped = Math.max(1, Math.min(totalPages, page));
    setCurrentPage(clamped);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const runAiSearch = async (promptOverride?: string) => {
    const queryText = typeof promptOverride === 'string' ? promptOverride : aiPrompt;
    if (allEvents.length === 0) return;

    setAiLoading(true);
    setAiError(null);
    try {
      const res = await fetch('/api/events/recommend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: queryText,
          userInterests,
          events: allEvents.map((e) => ({
            id: e.id,
            title: e.title,
            category: e.category,
            venue: e.venue,
            city: e.city,
            date: e.date,
            description: e.description,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAiError(data?.error || 'Could not get recommendations.');
        return;
      }
      setAiSummary(data.summary || null);
      setAiRecommendations(Array.isArray(data.recommendations) ? data.recommendations : []);
    } catch {
      setAiError('Network error while contacting Scout AI.');
    } finally {
      setAiLoading(false);
    }
  };

  const clearAiFilter = () => {
    setAiPrompt('');
    setAiSummary(null);
    setAiRecommendations([]);
    setAiError(null);
  };

  const handleToggleRsvp = async (event: AppEvent) => {
    if (!user?.uid) {
      alert('Please sign in to RSVP to community events.');
      return;
    }
    const currentlyGoing = event.attendees.includes(user.uid);
    setRsvpBusyId(event.id);
    try {
      await toggleEventRsvp(event.id, user.uid, currentlyGoing);
      setCommunityEvents((prev) =>
        prev.map((ev) => {
          if (ev.id !== event.id) return ev;
          const nextAttendees = currentlyGoing
            ? ev.attendees.filter((id) => id !== user.uid)
            : [...ev.attendees, user.uid];
          const nextNames = { ...(ev.attendeeNames || {}) };
          if (currentlyGoing) {
            delete nextNames[user.uid];
          } else {
            nextNames[user.uid] =
              user.displayName || user.email?.split('@')[0] || 'You';
          }
          return { ...ev, attendees: nextAttendees, attendeeNames: nextNames };
        })
      );
    } catch (err) {
      console.error('RSVP toggle failed:', err);
    } finally {
      setRsvpBusyId(null);
    }
  };

  const handleDeleteEvent = async (event: AppEvent) => {
    if (!user?.uid) return;
    const confirmed = window.confirm(`Delete "${event.title}"? This will remove it from Discover and the Map.`);
    if (!confirmed) return;

    setDeleteBusyId(event.id);
    try {
      await deleteCommunityEvent(event.id, user.uid);
      setCommunityEvents((prev) => prev.filter((ev) => ev.id !== event.id));
    } catch (err: any) {
      console.error('Delete event failed:', err);
      alert(err?.message || 'Could not delete event.');
    } finally {
      setDeleteBusyId(null);
    }
  };

  return (
    <div className="w-full max-w-6xl ml-[max(0px,calc((100vw-72rem)/2))] px-4 sm:px-6 pt-6 pb-24 md:pb-12 space-y-6 min-h-[calc(100vh-56px)]">
      {/* Top Header */}
      <div className="flex items-center justify-between gap-2 sm:gap-4">
        <h1 className="inline-flex items-center gap-2 sm:gap-2.5 text-xl sm:text-3xl font-extrabold font-heading text-slate-900 dark:text-white min-w-0">
          <Compass className="w-6 h-6 sm:w-8 sm:h-8 shrink-0" />
          <span className="truncate">Discover Events</span>
        </h1>

        <button
          type="button"
          onClick={() => {
            setEditingEvent(null);
            setIsCreateOpen(true);
          }}
          className="inline-flex items-center justify-center gap-1.5 sm:gap-2 px-3.5 sm:px-5 py-2 sm:py-2.5 rounded-2xl bg-[#B84A00] hover:bg-[#9E3F00] text-white text-xs sm:text-sm font-extrabold shadow-lg shadow-[#B84A00]/20 transition-all active:scale-95 cursor-pointer shrink-0 whitespace-nowrap"
        >
          <Plus className="w-4 h-4 shrink-0" />
          <span>Create Event</span>
        </button>
      </div>

      {/* Scout AI Event Finder Bar */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 shadow-sm space-y-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!aiPrompt.trim()) return;
            runAiSearch();
          }}
          className="flex flex-col sm:flex-row gap-2.5"
        >
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              maxLength={300}
              value={aiPrompt}
              onChange={(e) => setAiPrompt(e.target.value)}
              aria-label="Search events with Scout AI"
              placeholder="Ask Scout AI: e.g. 'chill live music this weekend' or 'outdoor sports'..."
              className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#007ABB]"
            />
          </div>

          <div className="flex items-stretch gap-2">
            <button
              type="submit"
              disabled={aiLoading || loading || !aiPrompt.trim()}
              className="flex-1 sm:flex-none px-3 sm:px-4 py-2.5 rounded-xl bg-[#007ABB] hover:bg-[#00669E] text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {aiLoading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              ) : (
                <Search className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>Find Events</span>
            </button>

            <button
              type="button"
              disabled={aiLoading || loading}
              onClick={() => {
                setAiPrompt('');
                runAiSearch('');
              }}
              className="flex-1 sm:flex-none px-3 sm:px-3.5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-all cursor-pointer disabled:opacity-60"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#CC5500] dark:text-[#FF8533] shrink-0" />
              <span>Recommend for me</span>
            </button>
          </div>
        </form>

        {aiError && (
          <p className="text-xs font-semibold text-rose-600 dark:text-rose-400">{aiError}</p>
        )}

        {aiSummary && (
          <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-[#007ABB]/10 dark:bg-[#007ABB]/20 border border-[#007ABB]/20 text-xs font-semibold text-[#005B8F] dark:text-[#B8E7FF]">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 shrink-0" />
              <span>{aiSummary}</span>
            </div>
            <button
              type="button"
              onClick={clearAiFilter}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg hover:bg-[#007ABB]/15 shrink-0 font-bold cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>Show all</span>
            </button>
          </div>
        )}
      </section>

      {/* Filter Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 w-full min-w-0">
        {/* Left: Country & Category Dropdowns */}
        <div
          ref={filterDropdownsRef}
          className="flex flex-wrap items-center gap-2 self-start sm:self-center shrink-0"
        >
          {/* Country Dropdown */}
          <div className="relative">
            <button
              type="button"
              aria-pressed={Boolean(selectedCountry)}
              aria-expanded={showCountryPicker}
              onClick={() => {
                setShowCategoryPicker(false);
                setShowCountryPicker((prev) => !prev);
              }}
              className={`h-9 px-3.5 rounded-full text-xs font-bold whitespace-nowrap inline-flex items-center gap-1.5 transition-all active:scale-95 cursor-pointer border ${
                selectedCountry
                  ? 'bg-[#007ABB] border-transparent text-white shadow-sm'
                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <span>{selectedCountry ? `Country: ${selectedCountry}` : 'Country'}</span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform duration-200 ${
                  showCountryPicker ? 'rotate-180' : ''
                }`}
              />
            </button>

            <AnimatePresence>
              {showCountryPicker && (
                <motion.div
                  initial={{ opacity: 0, y: -6, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.96 }}
                  transition={{ type: 'spring', stiffness: 480, damping: 30 }}
                  className="absolute left-0 top-full mt-2 w-48 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-2 z-40 space-y-1 origin-top-left"
                >
                  <div className="px-2 py-1 text-[10px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Choose Country
                  </div>
                  {COUNTRY_OPTIONS.map((code) => (
                    <button
                      key={code}
                      type="button"
                      onClick={() => {
                        setSelectedCountry(code === 'All' ? '' : code);
                        setShowCountryPicker(false);
                      }}
                      className={`w-full text-left px-2.5 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                        (code === 'All' && !selectedCountry) || selectedCountry === code
                          ? 'bg-[#007ABB] text-white'
                          : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {code === 'All' ? 'All Countries' : code}
                    </button>
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Category Dropdown */}
          <div className="relative">
            <button
              type="button"
              aria-pressed={selectedCategory !== 'All'}
              aria-expanded={showCategoryPicker}
              onClick={() => {
                setShowCountryPicker(false);
                setShowCategoryPicker((prev) => !prev);
              }}
              className={`h-9 px-3.5 rounded-full text-xs font-bold whitespace-nowrap inline-flex items-center gap-1.5 transition-all active:scale-95 cursor-pointer border ${
                selectedCategory !== 'All'
                  ? 'bg-[#007ABB] border-transparent text-white shadow-sm'
                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <span>
                {selectedCategory !== 'All' ? `Category: ${selectedCategory}` : 'Category'}
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform duration-200 ${
                  showCategoryPicker ? 'rotate-180' : ''
                }`}
              />
            </button>

            <AnimatePresence>
              {showCategoryPicker && (
                <motion.div
                  initial={{ opacity: 0, y: -6, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.96 }}
                  transition={{ type: 'spring', stiffness: 480, damping: 30 }}
                  className="absolute left-0 top-full mt-2 w-56 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-2 z-40 space-y-1 origin-top-left"
                >
                  <div className="px-2 py-1 text-[10px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Choose Category
                  </div>
                  {(['All', ...EVENT_CATEGORIES] as const).map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => {
                        setSelectedCategory(cat);
                        setShowCategoryPicker(false);
                      }}
                      className={`w-full text-left px-2.5 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                        selectedCategory === cat
                          ? 'bg-[#007ABB] text-white'
                          : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {cat === 'All' ? 'All Categories' : cat}
                    </button>
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        {/* Right: Source Tabs with Spring Sliding Pill */}
        <div className="inline-flex items-center flex-nowrap h-9 w-full sm:w-auto justify-between sm:justify-start p-1 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 self-start sm:self-center shrink-0">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'community', label: 'Community' },
              { id: 'live', label: 'Live Events' },
              { id: 'mine', label: `My Events (${myEventsCount})` },
            ] as const
          ).map((tab) => {
            const isSelected = selectedSource === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSelectedSource(tab.id)}
                className={`relative h-7 px-2.5 sm:px-3 rounded-full text-[11px] sm:text-xs font-bold inline-flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer whitespace-nowrap ${
                  isSelected
                    ? 'text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {isSelected && (
                  <motion.span
                    layoutId="discoverSourcePill"
                    transition={{
                      type: 'spring',
                      stiffness: 500,
                      damping: 32,
                      mass: 0.7,
                    }}
                    className="absolute inset-0 rounded-full bg-[#007ABB] shadow-sm"
                  />
                )}
                <span className="relative z-10">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Focused Event Banner when navigated from Map or Chat "See Event" */}
      {focusedEventId && (
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-2xl bg-[#007ABB]/10 dark:bg-[#007ABB]/20 border border-[#007ABB]/25 text-xs font-bold text-[#005B8F] dark:text-[#B8E7FF]">
          <span>
            {focusedFrom === 'chat'
              ? 'Showing selected event from Chat'
              : 'Showing selected event from Map'}
          </span>
          <button
            type="button"
            onClick={() => {
              setFocusedEventId(null);
              setFocusedFrom(null);
              router.push('/discover');
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white/80 dark:bg-slate-900/80 hover:bg-white dark:hover:bg-slate-900 text-[#007ABB] dark:text-[#B8E7FF] font-extrabold cursor-pointer shadow-sm whitespace-nowrap shrink-0"
          >
            <X className="w-3.5 h-3.5 shrink-0" />
            <span>Show all events</span>
          </button>
        </div>
      )}

      {/* Events Grid */}
      {loading ? (
        <div
          role="status"
          aria-live="polite"
          className="min-h-[38vh] flex flex-col items-center justify-center gap-4 py-12"
        >
          <style>{`
            @keyframes soloberty-accel-spin {
              0% { transform: rotate(0deg); }
              100% { transform: rotate(360deg); }
            }
          `}</style>
          <div className="relative flex items-center justify-center w-14 h-14">
            <div className="absolute inset-0 rounded-full border-4 border-slate-200/80 dark:border-slate-800" />
            <div
              className="w-14 h-14 rounded-full"
              style={{
                background:
                  'conic-gradient(from 0deg, transparent 0deg, rgba(0, 122, 187, 0.25) 35deg, #007ABB 85deg, #007ABB 125deg, rgba(0, 122, 187, 0.25) 175deg, transparent 210deg, transparent 360deg)',
                WebkitMask:
                  'radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 3.5px))',
                mask:
                  'radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 3.5px))',
                animation: 'soloberty-accel-spin 0.95s cubic-bezier(0.7, 0.05, 0.3, 0.95) infinite',
              }}
            />
          </div>
          <p className="text-sm font-bold text-slate-600 dark:text-slate-300 tracking-tight transition-opacity duration-300">
            {[
              activeCountryCode
                ? `Finding events in ${COUNTRY_CENTERS[activeCountryCode]?.name || activeCountryCode}...`
                : 'Finding events near you...',
              'Fetching live & community listings...',
              'Pinpointing exact venue locations...',
              'Organizing your lineup...',
              'Almost done...',
            ][loadingMsgIdx]}
          </p>
        </div>
      ) : paginatedEvents.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-10 text-center space-y-3">
          <Calendar className="w-8 h-8 mx-auto text-slate-400" />
          <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
            No events match these filters yet.
          </p>
          <button
            type="button"
            onClick={() => {
              setSelectedCategory('All');
              setSelectedSource('all');
              setSelectedCountry('');
              clearAiFilter();
            }}
            className="px-4 py-2 rounded-xl bg-[#007ABB] text-white text-xs font-extrabold cursor-pointer"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            {paginatedEvents.map((ev, idx) => (
              <EventCard
                key={ev.id}
                event={ev}
                priority={idx === 0}
                aiReason={aiReasonMap.get(ev.id)}
                currentUserId={user?.uid}
                userCoords={userCoords}
                onToggleRsvp={handleToggleRsvp}
                onShare={(target) => setSharingEvent(target)}
                onEdit={(target) => {
                  setEditingEvent(target);
                  setIsCreateOpen(true);
                }}
                onDelete={handleDeleteEvent}
                rsvpBusy={rsvpBusyId === ev.id}
                deleteBusy={deleteBusyId === ev.id}
              />
            ))}
          </div>

          {totalPages > 1 && (
            <nav
              aria-label="Events pagination"
              className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-4 border-t border-slate-200 dark:border-slate-800"
            >
              <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                Showing {(safePage - 1) * EVENTS_PER_PAGE + 1}–
                {(safePage - 1) * EVENTS_PER_PAGE + paginatedEvents.length}
                {hasMoreLive ? '+' : ` of ${totalKnownEvents}`} events
              </p>

              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => goToPage(safePage - 1)}
                  disabled={safePage <= 1}
                  aria-label="Previous page"
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Prev</span>
                </button>

                <div className="inline-flex items-center gap-1">
                  {Array.from({ length: totalPages }, (_, i) => i + 1).map((pageNum) => (
                    <button
                      key={pageNum}
                      type="button"
                      onClick={() => goToPage(pageNum)}
                      aria-current={pageNum === safePage ? 'page' : undefined}
                      className={`min-w-8 h-8 px-2 rounded-xl text-xs font-extrabold transition-colors cursor-pointer ${pageNum === safePage
                        ? 'bg-[#007ABB] text-white shadow-sm'
                        : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                    >
                      {pageNum}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => goToPage(safePage + 1)}
                  disabled={safePage >= totalPages}
                  aria-label="Next page"
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
                >
                  <span>Next</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </nav>
          )}
        </>
      )}

      {/* Create / Edit Event Modal (lazy-loaded only when opened) */}
      {isCreateOpen && (
        <CreateEventModal
          isOpen={isCreateOpen}
          editingEvent={editingEvent}
          onClose={() => {
            setIsCreateOpen(false);
            setEditingEvent(null);
          }}
          onCreated={(created) => setCommunityEvents((prev) => [created, ...prev])}
          onUpdated={(updated) =>
            setCommunityEvents((prev) =>
              prev.map((ev) => (ev.id === updated.id ? updated : ev))
            )
          }
          defaultCoords={userCoords}
          user={user}
        />
      )}

      {/* Share Event in Chat Modal (lazy-loaded only when opened) */}
      {sharingEvent && (
        <ShareEventModal
          event={sharingEvent}
          onClose={() => setSharingEvent(null)}
          user={user}
        />
      )}

      {/* One-time Discover Events Tips Modal (matches Feed & Map tips design) */}
      {showDiscoverTips && !user && (
        <div
          className="fixed inset-0 z-[2100] flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
          onClick={dismissDiscoverTips}
        >
          <div
            className="relative w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 text-slate-900 dark:text-slate-100 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <h2 className="text-base font-extrabold font-heading">
                How Discover Events Works
              </h2>
              <button
                type="button"
                onClick={dismissDiscoverTips}
                className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                aria-label="Close guide"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <ul className="space-y-3 text-xs sm:text-sm text-slate-600 dark:text-slate-300">
              <li className="flex items-start gap-2.5">
                <Sparkles className="w-4 h-4 text-[#007ABB] dark:text-[#B8E7FF] shrink-0 mt-0.5" />
                <span>
                  <strong className="text-slate-900 dark:text-white">Ask Scout AI</strong>{' '}
                  to find events by mood or tap <em>Recommend for me</em>.
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <MapPin className="w-4 h-4 text-[#CC5500] dark:text-[#FF8533] shrink-0 mt-0.5" />
                <span>
                  <strong className="text-slate-900 dark:text-white">Tap any location tag</strong>{' '}
                  on a card to fly straight to that event on the live Map.
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <Share2 className="w-4 h-4 text-[#007ABB] dark:text-[#B8E7FF] shrink-0 mt-0.5" />
                <span>
                  <strong className="text-slate-900 dark:text-white">Create &amp; share</strong>{' '}
                  your own community meetups or invite friends directly in Chat.
                </span>
              </li>
            </ul>

            <div className="pt-2">
              <button
                type="button"
                onClick={dismissDiscoverTips}
                className="w-full py-2.5 px-4 bg-[#007ABB] hover:bg-[#0088CC] text-white dark:bg-[#B8E7FF] dark:hover:bg-[#99D8FF] dark:text-slate-900 text-xs sm:text-sm font-extrabold rounded-xl shadow-md shadow-[#007ABB]/20 transition-all active:scale-95 cursor-pointer"
              >
                Got it, let&apos;s explore
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
