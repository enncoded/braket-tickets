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
import {injectQueries} from 'convex-angular';
import {ticketQrPayload} from '@shared/domain/ticket-qr';
import {TICKET_TRANSFER_IRREVERSIBLE_COPY} from '@shared/domain/ticket-transfer';

import {type Ticket} from '../../models/ticket.model';
import {
  TicketTransferControlsComponent,
  transferEmailInputId,
  transferTriggerId,
  transferValidateButtonId,
} from './ticket-transfer-controls.component';
import {TicketTransferState} from './ticket-transfer-state';
import {BrowserPlatformService} from '@/core/services/browser-platform.service';
import {EventDatePipe} from '@/utils/event-date.pipe';
import {EventEndTimePipe} from '@/utils/event-end-time.pipe';
import {MAX_EVENT_IDS_PER_BATCH} from '@/core/models/event.types';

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

  /** True when either the tickets query or any availability chunk has errored */
  readonly hasLoadError = computed(
    () =>
      !!this.paymentService.ticketsResource.error() ||
      Object.values(this.availabilityQueries.statuses()).some(
        (s) => s === 'error',
      ),
  );

  canTransferTicket(ticket: Ticket): boolean {
    return ticket.status === 'valid';
  }

  isTransferBusy(): boolean {
    return this.transfer.isBusy();
  }

  openTransferFlow(ticketId: Id<'tickets'>): void {
    if (this.isTransferBusy()) return;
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
    this.focusAfterRender(
      'ticket-transfer-success',
      () => !!this.transfer.success(),
    );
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
