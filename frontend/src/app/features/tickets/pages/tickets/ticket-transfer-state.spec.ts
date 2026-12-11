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
  pendingTransfersResource: {value: () => unknown[]};
  initiateTransfer: ReturnType<typeof vi.fn>;
  undoTransfer: ReturnType<typeof vi.fn>;
}

function createFakePaymentService(): FakePaymentService {
  return {
    pendingTransfersResource: {value: () => []},
    initiateTransfer: vi.fn(),
    undoTransfer: vi.fn(),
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

  it('accepts a well-formed address and shows the confirmation without an error', () => {
    state.open(TICKET_ID);
    state.updateEmail(TICKET_ID, 'friend@example.com');
    state.validateRecipient(TICKET_ID);

    expect(state.error()).toBeNull();
    expect(state.confirmation()).toEqual({
      ticketId: TICKET_ID,
      recipientEmail: 'friend@example.com',
    });
  });

  it('rejects a malformed address with an error instead of a confirmation', () => {
    state.open(TICKET_ID);
    state.updateEmail(TICKET_ID, 'not-an-email');
    state.validateRecipient(TICKET_ID);

    expect(state.error()).toBe('Enter a valid email address.');
    expect(state.confirmation()).toBeNull();
  });

  it('clears a previous send error before showing the confirmation again', async () => {
    payment.initiateTransfer.mockRejectedValueOnce(
      new Error('Transfer failed.'),
    );

    state.open(TICKET_ID);
    state.updateEmail(TICKET_ID, 'friend@example.com');
    state.validateRecipient(TICKET_ID);
    await state.start(TICKET_ID);

    // A failed send leaves the error under the email input, and the user can
    // press "Check recipient" again without editing the address.
    expect(state.error()).not.toBeNull();

    state.validateRecipient(TICKET_ID);

    expect(state.error()).toBeNull();
    expect(state.confirmation()).toEqual({
      ticketId: TICKET_ID,
      recipientEmail: 'friend@example.com',
    });
  });
});
