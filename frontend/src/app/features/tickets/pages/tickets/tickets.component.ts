import {
  afterNextRender,
  Component,
  inject,
  signal,
  computed,
  ChangeDetectionStrategy,
  Injector,
  runInInjectionContext,
} from '@angular/core';
import {A11yModule} from '@angular/cdk/a11y';
import {UpperCasePipe} from '@angular/common';
import {AuthService} from '@/core/services/auth.service';
import {PaymentService} from '@/features/tickets/services/payment.service';
import {ResaleService} from '@/features/tickets/services/resale.service';
import {extractErrorMessage} from '@/core/utils/error-message.utils';
import {ZardCardComponent} from '@ui/components/primitives/card/card.component';
import {AppQrComponent} from '../../components/qr/qr.component';
import {RouterLink} from '@angular/router';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {ZardSkeletonComponent} from '@ui/components/primitives/skeleton/skeleton.component';
import {ZardTooltipDirective} from '@ui/components/primitives/tooltip/tooltip';
import {EmptyStateComponent} from '@ui/components/primitives/empty-state/empty-state.component';
import {ContentLayoutComponent} from '@/layout/content-layout/content-layout.component';
import {toast} from 'ngx-sonner';
import {logger} from '@/utils/logger';
import {api} from '@convex/_generated/api';
import type {Id} from '@convex/_generated/dataModel';
import type {FunctionArgs} from 'convex/server';
import {injectQuery, injectQueries, skipToken} from 'convex-angular';
import {ticketQrPayload} from '@shared/domain/ticket-qr';
import {TICKET_TRANSFER_IRREVERSIBLE_COPY} from '@shared/domain/ticket-transfer';

import {
  type Ticket,
} from '../../models/ticket.model';
import {
  TicketTransferControlsComponent,
  transferEmailInputId,
  transferTriggerId,
  transferValidateButtonId,
} from './ticket-transfer-controls.component';
import {TicketTransferState} from './ticket-transfer-state';
import {type BatchAvailability} from '@/features/admin/services/events.service';
import type {ResaleListingStatus} from '@shared/domain/resale-listing-status';
import {BrowserPlatformService} from '@/core/services/browser-platform.service';
import {formatUsdCents} from '@shared/pricing/pricing-summary';
import {EventDatePipe} from '@/utils/event-date.pipe';
import {EventEndTimePipe} from '@/utils/event-end-time.pipe';
import {MAX_EVENT_IDS_PER_BATCH} from '@/core/models/event.types';

/** Resale listing data mapped to a ticket */
interface TicketResaleInfo {
  listingId: string;
  status: ResaleListingStatus;
}

@Component({
  selector: 'app-tickets',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    EventDatePipe,
    EventEndTimePipe,
    UpperCasePipe,
    RouterLink,
    ZardCardComponent,
    AppQrComponent,
    ZardButtonComponent,
    ZardIconComponent,
    ZardSkeletonComponent,
    ZardTooltipDirective,
    EmptyStateComponent,
    ContentLayoutComponent,
    TicketTransferControlsComponent,
    A11yModule,
  ],
  templateUrl: './tickets.component.html',
})
export class TicketsComponent {
  private auth = inject(AuthService);
  private paymentService = inject(PaymentService);
  private resaleService = inject(ResaleService);
  private browser = inject(BrowserPlatformService);
  private injector = inject(Injector);

  // Consume the service-based resource. `ticketsResource.value` is a plain
  // computed signal (not an Angular resource), so it never throws on error —
  // safe to read directly.
  readonly tickets = this.paymentService.ticketsResource.value;
  isLoading = this.paymentService.ticketsResource.isLoading;
  /**
   * Skeleton gate for the empty-list branch. Includes the optimistic
   * activation window (route admitted on a cached credential, auth not yet
   * settled) so a signed-in buyer never flashes "No tickets found" while the
   * profile-keyed query has not started.
   */
  readonly showTicketsSkeleton = computed(
    () => this.isLoading() || !this.auth.authSettled(),
  );
  readonly copiedId = signal<string | null>(null);
  readonly isDownloadingPdf = signal<string | null>(null);

  /** Shared with the dialog copy so the warning cannot drift. */
  readonly transferIrreversibleCopy = TICKET_TRANSFER_IRREVERSIBLE_COPY;

  readonly transfer = new TicketTransferState();

  // Resale state
  readonly isListingForResale = signal<string | null>(null);
  readonly isCancellingListing = signal<string | null>(null);
  readonly resaleConfirmationTicketId = signal<string | null>(null);
  private readonly optimisticResaleMap = signal<
    ReadonlyMap<string, TicketResaleInfo>
  >(new Map());
  private readonly hiddenResaleListingIds = signal<ReadonlySet<string>>(
    new Set(),
  );

  /** Unique event IDs from the user's tickets (for batch queries) */
  private readonly uniqueEventIds = computed(() => {
    const ids = new Set(this.tickets().map((t) => t.eventId));
    return [...ids];
  });

  /**
   * Live availability subscriptions, one per chunk of event ids. `now` is
   * frozen at subscribe time (Date.now() is not a signal), mirroring
   * event-details' availabilityQuery: the callback re-runs only when
   * uniqueEventIds() changes, so there is no minute-timer resubscribe.
   */
  private readonly availabilityQueries = injectQueries(() => {
    const eventIds = this.uniqueEventIds();
    if (eventIds.length === 0) return {};
    const now = Math.floor(Date.now() / 60000) * 60000;
    const defs: Record<
      string,
      {
        query: typeof api.events.public.getBatchAvailability;
        args: FunctionArgs<typeof api.events.public.getBatchAvailability>;
      }
    > = {};
    for (let i = 0; i < eventIds.length; i += MAX_EVENT_IDS_PER_BATCH) {
      const chunk = eventIds.slice(
        i,
        i + MAX_EVENT_IDS_PER_BATCH,
      ) as Id<'events'>[];
      defs[`chunk_${i / MAX_EVENT_IDS_PER_BATCH}`] = {
        query: api.events.public.getBatchAvailability,
        args: {eventIds: chunk, now},
      };
    }
    return defs;
  });

  /** Merged availability map across all chunk subscriptions. */
  private readonly availabilityMap = computed<BatchAvailability>(() => {
    const merged: BatchAvailability = {};
    for (const chunk of Object.values(this.availabilityQueries.results())) {
      if (chunk) Object.assign(merged, chunk);
    }
    return merged;
  });

  /** True when either the tickets query or any availability chunk has errored */
  readonly hasLoadError = computed(
    () =>
      !!this.paymentService.ticketsResource.error() ||
      Object.values(this.availabilityQueries.statuses()).some(
        (s) => s === 'error',
      ),
  );

  /** Realtime resale listings for the user's tickets, keyed by event */
  private readonly resaleListingsQuery = injectQuery(
    api.resale.listings.getMyResaleListingsBatch,
    () => {
      const eventIds = this.uniqueEventIds();
      if (eventIds.length === 0) return skipToken;
      return {
        eventIds,
      };
    },
  );

  /** Map of ticketId -> active resale info for O(1) lookup */
  private readonly resaleMap = computed(() => {
    const listings = this.resaleListingsQuery.data() ?? {};
    const hiddenListingIds = this.hiddenResaleListingIds();
    const map = new Map<string, TicketResaleInfo>();
    for (const eventListings of Object.values(listings)) {
      for (const listing of eventListings) {
        if (
          !hiddenListingIds.has(listing._id) &&
          (listing.status === 'listed' || listing.status === 'pending')
        ) {
          map.set(listing.ticketId, {
            listingId: listing._id,
            status: listing.status,
          });
        }
      }
    }
    for (const [ticketId, resale] of this.optimisticResaleMap()) {
      if (!hiddenListingIds.has(resale.listingId) && !map.has(ticketId)) {
        map.set(ticketId, resale);
      }
    }
    return map;
  });

  /** Get resale info for a specific ticket */
  getResaleInfo(ticketId: string): TicketResaleInfo | undefined {
    return this.resaleMap().get(ticketId);
  }

  canTransferTicket(ticket: Ticket): boolean {
    return ticket.status === 'valid' && !this.getResaleInfo(ticket._id);
  }

  isTransferBusy(): boolean {
    return (
      this.transfer.isBusy() ||
      this.isListingForResale() !== null ||
      this.isCancellingListing() !== null
    );
  }

  openTransferFlow(ticketId: Id<'tickets'>): void {
    if (this.isTransferBusy()) return;
    this.resaleConfirmationTicketId.set(null);
    this.transfer.open(ticketId);
    this.focusTransferEmailInput(ticketId);
  }

  closeTransferFlow(ticketId: Id<'tickets'>): void {
    this.transfer.close(ticketId);
    this.focusTransferTrigger(ticketId);
  }

  validateTransferRecipient(ticketId: Id<'tickets'>): void {
    // The dialog's trap captures focus, but the safe default is the Cancel
    // button for a destructive, irreversible action, so land it there
    // explicitly. Escape and backdrop click also cancel.
    if (this.transfer.validateRecipient(ticketId)) {
      this.focusAfterRender(
        'ticket-transfer-dialog-cancel',
        () => this.transfer.confirmation()?.ticketId === ticketId,
      );
    }
  }

  cancelTransferConfirmation(ticketId: string): void {
    this.transfer.clearConfirmation();
    this.focusTransferValidateButton(ticketId);
  }

  dismissTransferSuccess(): void {
    this.transfer.dismissSuccess();
  }

  confirmTransferTicket(ticketId: Id<'tickets'>): void {
    void this.transfer.start(ticketId).then((moved) => {
      if (moved) {
        this.focusTransferSuccess();
      } else if (this.transfer.errorTicketId() === ticketId) {
        this.focusTransferEmailInput(ticketId);
      } else {
        this.focusTransferValidateButton(ticketId);
      }
    });
  }

  private focusTransferEmailInput(ticketId: string): void {
    this.focusAfterRender(
      transferEmailInputId(ticketId),
      () => this.transfer.flowTicketId() === ticketId,
    );
  }

  private focusTransferValidateButton(ticketId: string): void {
    this.focusAfterRender(
      transferValidateButtonId(ticketId),
      () => this.transfer.flowTicketId() === ticketId,
    );
  }

  private focusTransferTrigger(ticketId: string): void {
    this.focusAfterRender(
      transferTriggerId(ticketId),
      () => this.transfer.flowTicketId() !== ticketId,
    );
  }

  private focusTransferSuccess(): void {
    this.focusAfterRender('ticket-transfer-success', () => !!this.transfer.success());
  }

  private focusAfterRender(elementId: string, guard?: () => boolean): void {
    runInInjectionContext(this.injector, () => {
      afterNextRender({
        write: () => {
          if (guard && !guard()) return;
          this.browser.focusElementById(elementId);
        },
      });
    });
  }

  /** QR payload for a ticket, matching the backend PDF generator. */
  ticketQrData(ticket: Ticket): string {
    return ticketQrPayload(ticket._id, ticket.qrCode);
  }

  /** Check if resale is enabled for a ticket's event */
  isResaleEnabled(ticket: Ticket): boolean {
    // Check from resolved event first (avoids waiting for availability fetch)
    const eventDoc = ticket.resolvedEvent;
    if (eventDoc && 'resaleEnabled' in eventDoc) {
      return eventDoc.resaleEnabled === true;
    }
    // Fallback to availability data — map is {} while chunks load
    const avail = this.availabilityMap();
    const eventAvail = avail[ticket.eventId];
    if (eventAvail && 'resaleEnabled' in eventAvail) {
      return eventAvail.resaleEnabled === true;
    }
    return false;
  }

  /** Check if an event is sold out */
  isEventSoldOut(eventId: string): boolean {
    const avail = this.availabilityMap();
    const eventAvail = avail[eventId];
    if (eventAvail && 'isSoldOut' in eventAvail) {
      return eventAvail.isSoldOut;
    }
    return false;
  }

  /** Get the number of resale listings in queue for an event */
  getResaleQueueCount(eventId: string): number {
    const avail = this.availabilityMap();
    const eventAvail = avail[eventId];
    if (eventAvail && 'resaleAvailable' in eventAvail) {
      return eventAvail.resaleAvailable ?? 0;
    }
    return 0;
  }

  resaleDisclosure(ticket: Ticket): {
    originalPrice: string;
    feePercent: string;
    feeAmount: string;
    expectedRefund: string;
    lostProcessingFee: string;
  } | null {
    const settlement = ticket.resaleSellerSettlement;
    const resaleFeePct = ticket.resolvedEvent?.resaleFeePct ?? 0;
    if (!settlement) return null;

    return {
      originalPrice: formatUsdCents(settlement.sellerPaidAmount),
      feePercent: resaleFeePct.toFixed(1).replace(/\.0$/, ''),
      feeAmount: formatUsdCents(settlement.resaleFeeCents),
      expectedRefund: formatUsdCents(settlement.sellerRefundAmount),
      lostProcessingFee: formatUsdCents(settlement.lostProcessingFeeCents),
    };
  }

  canConfirmResaleListing(ticket: Ticket): boolean {
    return ticket.resaleSellerSettlement !== undefined;
  }

  openResaleListingFlow(ticketId: Id<'tickets'>) {
    if (this.isListingForResale() !== null || this.getResaleInfo(ticketId))
      return;
    this.transfer.close(ticketId);
    this.resaleConfirmationTicketId.set(ticketId);
    this.focusConfirmResaleButton(ticketId);
  }

  closeResaleListingFlow(ticketId: string) {
    if (this.isListingForResale() === ticketId) return;
    if (this.resaleConfirmationTicketId() === ticketId) {
      this.resaleConfirmationTicketId.set(null);
    }
  }

  async confirmListForResale(ticketId: string) {
    if (this.isListingForResale() !== null || this.getResaleInfo(ticketId))
      return;
    const ticket = this.tickets().find(
      (candidate) => candidate._id === ticketId,
    );
    if (!ticket || !this.canConfirmResaleListing(ticket)) {
      toast.error(
        "We can't calculate the resale payout for this ticket yet. Contact support before listing it.",
      );
      return;
    }
    this.isListingForResale.set(ticketId);
    try {
      const listingId = await this.resaleService.listTicketForResale(ticketId);
      this.optimisticResaleMap.update((current) => {
        const next = new Map(current);
        next.set(ticketId, {listingId, status: 'listed'});
        return next;
      });
      this.resaleConfirmationTicketId.set(null);
      toast.success('Ticket listed for resale');
    } catch (err: unknown) {
      toast.error(extractErrorMessage(err));
      logger.error('Failed to list ticket for resale', err);
    } finally {
      this.isListingForResale.set(null);
    }
  }

  resaleConfirmButtonId(ticketId: string): string {
    return `ticket-resale-confirm-${ticketId.replace(/[^A-Za-z0-9_-]/g, '-')}`;
  }

  private focusConfirmResaleButton(ticketId: string): void {
    this.focusAfterRender(
      this.resaleConfirmButtonId(ticketId),
      () => this.resaleConfirmationTicketId() === ticketId,
    );
  }

  async cancelResaleListing(listingId: string, ticketId: string) {
    this.isCancellingListing.set(ticketId);
    try {
      await this.resaleService.cancelResaleListing(listingId);
      this.hiddenResaleListingIds.update((current) => {
        const next = new Set(current);
        next.add(listingId);
        return next;
      });
      this.optimisticResaleMap.update((current) => {
        const next = new Map(current);
        next.delete(ticketId);
        return next;
      });
      toast.success('Resale listing cancelled');
    } catch (err: unknown) {
      toast.error(extractErrorMessage(err));
      logger.error('Failed to cancel resale listing', err);
    } finally {
      this.isCancellingListing.set(null);
    }
  }

  async downloadTicketPdf(ticketId: string) {
    this.isDownloadingPdf.set(ticketId);
    try {
      const dataUrl = await this.paymentService.getMyTicketPdf(
        ticketId as Id<'tickets'>,
      );
      this.browser.navigateWithAnchor(dataUrl, `ticket-${ticketId}.pdf`);
      toast.success('Ticket PDF download started.');
    } catch (err: unknown) {
      logger.error('Failed to download ticket PDF', err);
      toast.error('Failed to generate ticket PDF');
    } finally {
      this.isDownloadingPdf.set(null);
    }
  }

  copyId(id: string) {
    this.browser.writeClipboardText(id).then(
      () => {
        this.copiedId.set(id);
        toast.success('Ticket ID copied.');
        setTimeout(() => {
          if (this.copiedId() === id) {
            this.copiedId.set(null);
          }
        }, 2000);
      },
      (err) => {
        logger.error('Failed to copy ticket ID', err);
        toast.error('Failed to copy ticket ID.');
      },
    );
  }
}
