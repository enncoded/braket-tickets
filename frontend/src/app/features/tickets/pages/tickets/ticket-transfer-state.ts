import {inject, signal} from '@angular/core';
import {toast} from 'ngx-sonner';
import {PaymentService} from '../../services/payment.service';
import {extractErrorMessage} from '@/core/utils/error-message.utils';
import {logger} from '@/utils/logger';
import {type Id} from '@convex/_generated/dataModel';
import {type TicketTransferConfirmation} from './ticket-transfer-controls.component';

/** Mirrors `EMAIL_REGEX` in `backend/convex/lib/validation.ts`. */
const TRANSFER_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface TicketTransferSuccess {
  ticketId: string;
  recipientEmail: string;
}

/**
 * The sender's transfer flow for the tickets page: which ticket's panel is
 * open, the typed email per ticket, the confirmation dialog, the error, the
 * in-flight flag, and the post-transfer success note.
 *
 * A transfer is immediate: confirming calls the one backend mutation, and on
 * success the ticket leaves the list. There is no pending state to track.
 */
export class TicketTransferState {
  private readonly paymentService = inject(PaymentService);

  readonly flowTicketId = signal<string | null>(null);
  readonly isTransferringTicket = signal<string | null>(null);
  readonly confirmation = signal<TicketTransferConfirmation | null>(null);
  readonly error = signal<string | null>(null);
  readonly errorTicketId = signal<string | null>(null);
  readonly success = signal<TicketTransferSuccess | null>(null);
  private readonly emailByTicketId = signal<ReadonlyMap<string, string>>(
    new Map(),
  );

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

  dismissSuccess(): void {
    this.success.set(null);
  }

  validateRecipient(ticketId: Id<'tickets'>): boolean {
    const email = this.email(ticketId).trim();
    if (!email) {
      this.setError(ticketId, 'Enter a recipient email.');
      return false;
    }
    if (!TRANSFER_EMAIL_REGEX.test(email)) {
      this.setError(ticketId, 'Enter a valid email address.');
      return false;
    }
    // The confirmation replaces the error row; clearing it here means a
    // previous send failure cannot sit under a dialog that says "confirm".
    this.clearError();
    this.confirmation.set({ticketId, recipientEmail: email});
    return true;
  }

  /**
   * Runs the transfer. Returns true when the ticket moved, so the page can move
   * focus to the success note; on failure the caller focuses the email input.
   */
  async start(ticketId: Id<'tickets'>): Promise<boolean> {
    const confirmation = this.confirmation();
    if (
      !confirmation ||
      confirmation.ticketId !== ticketId ||
      this.isTransferringTicket() !== null
    ) {
      return false;
    }

    const recipientEmail = confirmation.recipientEmail;
    this.isTransferringTicket.set(ticketId);
    this.clearError();
    try {
      await this.paymentService.confirmTransfer(ticketId, recipientEmail);
      this.confirmation.set(null);
      this.flowTicketId.set(null);
      this.emailByTicketId.update((current) => {
        const next = new Map(current);
        next.delete(ticketId);
        return next;
      });
      this.success.set({ticketId, recipientEmail});
      toast.success(`Ticket sent to ${recipientEmail}.`);
      return true;
    } catch (err: unknown) {
      const message = extractErrorMessage(err);
      this.setError(ticketId, message);
      // The failed attempt is over; close the dialog so the sender can fix the
      // address under the error instead of confirming the same one again.
      this.confirmation.set(null);
      toast.error(message);
      logger.error('Failed to transfer ticket', err);
      return false;
    } finally {
      this.isTransferringTicket.set(null);
    }
  }

  open(ticketId: Id<'tickets'>): void {
    this.flowTicketId.set(ticketId);
    this.confirmation.set(null);
    this.success.set(null);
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
    return this.isTransferringTicket() !== null;
  }

  private clearError(): void {
    this.error.set(null);
    this.errorTicketId.set(null);
  }

  private setError(ticketId: string, message: string): void {
    this.error.set(message);
    this.errorTicketId.set(ticketId);
  }
}
