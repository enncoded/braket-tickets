import {provideZonelessChangeDetection} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {type Id} from '@convex/_generated/dataModel';
import {PaymentService} from '../../services/payment.service';
import {TicketTransferState} from './ticket-transfer-state';

vi.mock('ngx-sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const TICKET_ID = 'ticket1' as Id<'tickets'>;

interface FakePaymentService {
  confirmTransfer: ReturnType<typeof vi.fn>;
}

function createFakePaymentService(): FakePaymentService {
  return {
    confirmTransfer: vi.fn(),
  };
}

describe('TicketTransferState', () => {
  let payment: FakePaymentService;
  let state: TicketTransferState;

  beforeEach(() => {
    payment = createFakePaymentService();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        {provide: PaymentService, useValue: payment},
      ],
    });
    state = TestBed.runInInjectionContext(() => new TicketTransferState());
  });

  it('accepts a well-formed address and opens the confirmation', () => {
    state.open(TICKET_ID);
    state.updateEmail(TICKET_ID, 'friend@example.com');
    expect(state.validateRecipient(TICKET_ID)).toBe(true);

    expect(state.error()).toBeNull();
    expect(state.confirmation()).toEqual({
      ticketId: TICKET_ID,
      recipientEmail: 'friend@example.com',
    });
  });

  it('rejects a malformed address with an error instead of a confirmation', () => {
    state.open(TICKET_ID);
    state.updateEmail(TICKET_ID, 'not-an-email');
    expect(state.validateRecipient(TICKET_ID)).toBe(false);

    expect(state.error()).toBe('Enter a valid email address.');
    expect(state.confirmation()).toBeNull();
  });

  it('clears a previous send error before showing the confirmation again', async () => {
    payment.confirmTransfer.mockRejectedValueOnce(new Error('Transfer failed.'));

    state.open(TICKET_ID);
    state.updateEmail(TICKET_ID, 'friend@example.com');
    state.validateRecipient(TICKET_ID);
    await state.start(TICKET_ID);

    // A failed send leaves the error under the email input, and the user can
    // press "Check recipient" again without editing the address.
    expect(state.error()).not.toBeNull();
    expect(state.confirmation()).toBeNull();

    state.validateRecipient(TICKET_ID);

    expect(state.error()).toBeNull();
    expect(state.confirmation()).toEqual({
      ticketId: TICKET_ID,
      recipientEmail: 'friend@example.com',
    });
  });

  it('closes the dialog, clears the flow and records success after a transfer', async () => {
    payment.confirmTransfer.mockResolvedValueOnce('TR1');

    state.open(TICKET_ID);
    state.updateEmail(TICKET_ID, 'friend@example.com');
    state.validateRecipient(TICKET_ID);
    const moved = await state.start(TICKET_ID);

    expect(moved).toBe(true);
    expect(payment.confirmTransfer).toHaveBeenCalledWith(
      TICKET_ID,
      'friend@example.com',
    );
    expect(state.confirmation()).toBeNull();
    expect(state.flowTicketId()).toBeNull();
    expect(state.success()).toEqual({
      ticketId: TICKET_ID,
      recipientEmail: 'friend@example.com',
    });
    expect(state.email(TICKET_ID)).toBe('');
  });

  it('closes the dialog, keeps the error and returns false when the transfer fails', async () => {
    payment.confirmTransfer.mockRejectedValueOnce(
      new Error(
        'Transfer failed. The recipient needs a Braket account that can access this event.',
      ),
    );

    state.open(TICKET_ID);
    state.updateEmail(TICKET_ID, 'friend@example.com');
    state.validateRecipient(TICKET_ID);
    const moved = await state.start(TICKET_ID);

    expect(moved).toBe(false);
    expect(state.confirmation()).toBeNull();
    expect(state.flowTicketId()).toBe(TICKET_ID);
    expect(state.success()).toBeNull();
    expect(state.error()).toContain('recipient needs a Braket account');
    expect(state.errorTicketId()).toBe(TICKET_ID);
  });

  it('dismisses the success note', () => {
    state.success.set({
      ticketId: TICKET_ID,
      recipientEmail: 'friend@example.com',
    });

    state.dismissSuccess();

    expect(state.success()).toBeNull();
  });
});
