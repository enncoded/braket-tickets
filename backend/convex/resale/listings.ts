/**
 * Compatibility shims for the deleted resale subsystem.
 *
 * The resale engine (listings, settlement, notifications, cleanup) is gone.
 * These exports keep the old `api.resale.listings.*` paths registered for one
 * release so an already-loaded frontend bundle does not crash. Every mutating
 * call fails closed; reads return empty. The frontend resale surface is removed
 * in the same release, and this module goes with it.
 */
import {v} from 'convex/values';
import {mutation, query} from '../_generated/server';
import {throwInvalidState} from '../lib/errors';
import {resaleListingFields} from '../lib/events/validators';

const resaleListingValidator = v.object(resaleListingFields);
const resaleListingsByEventValidator = v.record(
  v.string(),
  v.array(resaleListingValidator),
);

export const listTicketForResale = mutation({
  args: {ticketId: v.id('tickets')},
  returns: v.id('resale_listings'),
  handler: async () => {
    throwInvalidState('Resale is no longer available');
  },
});

export const cancelResaleListing = mutation({
  args: {listingId: v.id('resale_listings')},
  returns: v.null(),
  handler: async () => {
    throwInvalidState('Resale is no longer available');
  },
});

export const getMyResaleListings = query({
  args: {eventId: v.id('events')},
  returns: v.array(resaleListingValidator),
  handler: async () => [],
});

export const getMyResaleListingsBatch = query({
  args: {eventIds: v.array(v.id('events'))},
  returns: resaleListingsByEventValidator,
  handler: async () => ({}),
});

export const subscribeToResaleNotifications = mutation({
  args: {eventId: v.id('events')},
  returns: v.id('resale_notifications'),
  handler: async () => {
    throwInvalidState('Resale is no longer available');
  },
});

export const unsubscribeFromResaleNotifications = mutation({
  args: {eventId: v.id('events')},
  returns: v.null(),
  handler: async () => null,
});
