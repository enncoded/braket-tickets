import type {Doc, Id} from '../../_generated/dataModel';
import type {QueryCtx} from '../../_generated/server';
import {ACTIVE_RESALE_LISTING_STATUSES} from '../resale_listing_transitions';

type QueryableDb = Pick<QueryCtx['db'], 'query'>;

/**
 * The listing that currently holds a ticket for resale, or `null`.
 *
 * Shared on purpose: the listing guard, the check-in resolver and the transfer
 * guard have to agree about which statuses count.
 */
export async function findActiveListingForTicket(
  db: QueryableDb,
  ticketId: Id<'tickets'>,
): Promise<Doc<'resale_listings'> | null> {
  for (const status of ACTIVE_RESALE_LISTING_STATUSES) {
    const listing = await db
      .query('resale_listings')
      .withIndex('by_ticket_and_status', (q) =>
        q.eq('ticketId', ticketId).eq('status', status),
      )
      .first();
    if (listing) return listing;
  }
  return null;
}

export async function getGroupedResaleListingsByEvent(
  db: QueryableDb,
  sellerId: Id<'users'>,
  eventIds: Id<'events'>[],
): Promise<Record<string, Doc<'resale_listings'>[]>> {
  if (eventIds.length === 0) {
    return {};
  }

  const requestedEventIds = new Set<Id<'events'>>(eventIds);
  const listings = await db
    .query('resale_listings')
    .withIndex('by_seller_event', (q) => q.eq('sellerId', sellerId))
    .take(1000);

  const groupedByEvent: Record<string, Doc<'resale_listings'>[]> = {};
  for (const eventId of eventIds) {
    groupedByEvent[eventId] = [];
  }

  for (const listing of listings) {
    if (!requestedEventIds.has(listing.eventId)) continue;
    groupedByEvent[listing.eventId].push(listing);
  }

  for (const eventId of eventIds) {
    groupedByEvent[eventId].sort((a, b) => b._creationTime - a._creationTime);
  }

  return groupedByEvent;
}
