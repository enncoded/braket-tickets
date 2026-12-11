import {DestroyRef, effect, inject, signal} from '@angular/core';
import {toast} from 'ngx-sonner';
import {PaymentService} from '../../services/payment.service';
import {extractErrorMessage} from '@/core/utils/error-message.utils';
import {logger} from '@/utils/logger';
import {type Id} from '@convex/_generated/dataModel';
import {type PendingTicketTransfer} from '../../models/ticket.model';
import {type TicketTransferConfirmation} from './ticket-transfer-controls.component';

/** Mirrors `EMAIL_REGEX` in `backend/convex/lib/validation.ts`. */
const TRANSFER_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The sender's transfer flow for the tickets page: which ticket's panel is
 * open, the typed email per ticket, the confirmation, the error, and the
 * in-flight flags. The page owns an instance and the controls component
 * renders it.
 */
export class TicketTransferState {
  private readonly paymentService = inject(PaymentService);
  private readonly destroyRef = inject(DestroyRef);

  readonly flowTicketId = signal<string | null>(null);
  readonly isTransferringTicket = signal<string | null>(null);
  readonly undoingTransferIds = signal<ReadonlySet<string>>(new Set());
  readonly confirmation = signal<TicketTransferConfirmation | null>(null);
  readonly error = signal<string | null>(null);
  readonly errorTicketId = signal<string | null>(null);
  readonly now = signal(Date.now());
  private readonly emailByTicketId = signal<ReadonlyMap<string, string>>(
    new Map(),
  );
  private nowInterval: ReturnType<typeof setInterval> | null = null;

  constructor() {
    // The undo button flips at activateAt, not when the row leaves the list.
    effect(() => {
      if (this.paymentService.pendingTransfersResource.value().length > 0) {
        this.startNowTicker();
      } else {
        this.stopNowTicker();
      }
    });
    this.destroyRef.onDestroy(() => this.stopNowTicker());
  }

  email(ticketId: Id<'tickets'>): string {
    return this.emailByTicketId().get(ticketId) ?? '';
  }

  updateEmail(ticketId: Id<'tickets'>, email: string): void {
    this.emailByTicketId.update((current) => {
      const next = new Map(current);
      next.set(ticketId, email);
      return next;
    });
    if (this.confirmation()?.ticketId === ticketId) {
      this.confirmation.set(null);
    }
    this.clearError();
  }

  clearConfirmation(): void {
    this.confirmation.set(null);
  }

  validateRecipient(ticketId: Id<'tickets'>): void {
    const email = this.email(ticketId).trim();
    if (!email) {
      this.setError(ticketId, 'Enter a recipient email.');
      return;
    }
    if (!TRANSFER_EMAIL_REGEX.test(email)) {
      this.setError(ticketId, 'Enter a valid email address.');
      return;
    }
    // The confirmation replaces the error row; clearing it here means a
    // previous send failure cannot sit under a panel that says "confirm".
    this.clearError();
    this.confirmation.set({ticketId, recipientEmail: email});
  }

  async start(ticketId: Id<'tickets'>): Promise<void> {
    const confirmation = this.confirmation();
    if (
      !confirmation ||
      confirmation.ticketId !== ticketId ||
      this.isTransferringTicket() !== null
    ) {
      return;
    }

    this.isTransferringTicket.set(ticketId);
    this.clearError();
    try {
      await this.paymentService.initiateTransfer(
        ticketId,
        confirmation.recipientEmail,
      );
      this.confirmation.set(null);
      this.flowTicketId.set(null);
      this.emailByTicketId.update((current) => {
        const next = new Map(current);
        next.delete(ticketId);
        return next;
      });
      toast.success('Transfer started. You can undo until the timer runs out.');
    } catch (err: unknown) {
      const message = extractErrorMessage(err);
      this.setError(ticketId, message);
      toast.error(message);
      logger.error('Failed to start ticket transfer', err);
    } finally {
      this.isTransferringTicket.set(null);
    }
  }

  isUndoing(transferId: string): boolean {
    return this.undoingTransferIds().has(transferId);
  }

  async undo(pending: PendingTicketTransfer): Promise<void> {
    const transferId = pending.transferId;
    if (this.isUndoing(transferId)) return;
    this.undoingTransferIds.update((current) => {
      const next = new Set(current);
      next.add(transferId);
      return next;
    });
    try {
      await this.paymentService.undoTransfer(transferId);
      toast.success('Transfer undone.');
    } catch (err: unknown) {
      toast.error(extractErrorMessage(err));
      logger.error('Failed to undo ticket transfer', err);
    } finally {
      this.undoingTransferIds.update((current) => {
        const next = new Set(current);
        next.delete(transferId);
        return next;
      });
    }
  }

  open(ticketId: Id<'tickets'>): void {
    this.flowTicketId.set(ticketId);
    this.confirmation.set(null);
    this.clearError();
  }

  close(ticketId: Id<'tickets'>): void {
    if (this.isTransferringTicket() === ticketId) return;
    if (this.flowTicketId() === ticketId) {
      this.flowTicketId.set(null);
      this.confirmation.set(null);
      this.clearError();
    }
  }

  isBusy(): boolean {
    return (
      this.isTransferringTicket() !== null || this.undoingTransferIds().size > 0
    );
  }

  private clearError(): void {
    this.error.set(null);
    this.errorTicketId.set(null);
  }

  private setError(ticketId: string, message: string): void {
    this.error.set(message);
    this.errorTicketId.set(ticketId);
  }

  private startNowTicker(): void {
    if (this.nowInterval !== null) return;
    this.now.set(Date.now());
    this.nowInterval = setInterval(() => this.now.set(Date.now()), 1000);
  }

  private stopNowTicker(): void {
    if (this.nowInterval === null) return;
    clearInterval(this.nowInterval);
    this.nowInterval = null;
  }
}
