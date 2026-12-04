import { EventsDiscoveryClient } from '../../components/Events/EventsDiscoveryClient';
import { fetchCommunityEventsServer } from '../../lib/events/serverCommunityEvents';

export const revalidate = 60;

export const metadata = {
  title: 'Discover Events | Soloberty',
  description:
    'Discover local live and community events, ask Soloberty Scout AI for tailored recommendations, or host your own meetup.',
};

export default async function DiscoverPage() {
  const initialCommunityEvents = await fetchCommunityEventsServer();
  return (
    <EventsDiscoveryClient
      initialEvents={[]}
      initialCommunityEvents={initialCommunityEvents}
    />
  );
}
