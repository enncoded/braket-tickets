import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {TicketsComponent} from './tickets.component';
import {PaymentService} from '@/features/tickets/services/payment.service';
import {AuthService} from '@/core/services/auth.service';
import {ResaleService} from '@/features/tickets/services/resale.service';
import {CONVEX} from 'convex-angular';
import {api} from '@convex/_generated/api';
import {
  getFunctionName,
  type FunctionArgs,
  type FunctionReference,
} from 'convex/server';
import {signal} from '@angular/core';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {ZardTicketsHarness} from './tickets.component.harness';
import {waitForHarnessCondition} from '@/testing/harness-wait';
import {provideRouter} from '@angular/router';
import {vi, describe, it, expect, beforeEach} from 'vitest';
import {toast} from 'ngx-sonner';
import {BrowserPlatformService} from '@/core/services/browser-platform.service';
import {
  createMockConvexClient,
  type MockConvexClient,
} from '@/testing/mock-types';

// The Convex `api` proxy returns a fresh reference object on every property
// access, so identity comparison never holds. Compare by stable function name.
const BATCH_AVAILABILITY_NAME = getFunctionName(
  api.events.public.getBatchAvailability,
);
const isBatchAvailabilityQuery = (query: unknown): boolean =>
  getFunctionName(query as FunctionReference<'query'>) ===
  BATCH_AVAILABILITY_NAME;

describe('TicketsComponent', () => {
  let component: TicketsComponent;
  let fixture: ComponentFixture<TicketsComponent>;
  let harness: ZardTicketsHarness;

  // Mock signals for ticketsResource
  const ticketsValue = signal<unknown[] | undefined>([]);
  const ticketsIsLoading = signal(false);
  const ticketsError = signal<Error | undefined>(undefined);
  const pendingTransfersValue = signal<unknown[] | undefined>([]);

  const paymentServiceMock = {
    getMyTickets: vi.fn().mockResolvedValue([]),
    getMyTicketPdf: vi
      .fn()
      .mockResolvedValue('data:application/pdf;base64,abc123'),
    ticketsResource: {
      value: ticketsValue,
      isLoading: ticketsIsLoading,
      error: ticketsError,
    },
    pendingTransfersResource: {
      value: pendingTransfersValue,
    },
    initiateTransfer: vi.fn().mockResolvedValue('transfer-1'),
    undoTransfer: vi.fn().mockResolvedValue(undefined),
    triggerRefresh: vi.fn(),
  };

  const authSettledSignal = signal(true);
  const authServiceMock = {
    user: signal({_id: 'U1', name: 'Test User'}),
    userRole: signal('user'),
    authSettled: authSettledSignal,
    isScannerStaff: signal(false),
    isCommunityAdmin: signal(false),
    logout: vi.fn(),
  };

  const resaleServiceMock = {
    listTicketForResale: vi.fn().mockResolvedValue('listing-1'),
    cancelResaleListing: vi.fn().mockResolvedValue(undefined),
  };

  let availabilityByKey: Record<string, Record<string, unknown>>;
  let resaleListingsByKey: Record<
    string,
    Record<string, {_id: string; ticketId: string; status: string}[]>
  >;

  const convexClientMock: MockConvexClient = createMockConvexClient();
  const browserPlatformMock = {
    navigateWithAnchor: vi.fn(),
    writeClipboardText: vi.fn().mockResolvedValue(undefined),
    focusElementById: vi.fn((id: string) => {
      document.getElementById(id)?.focus();
    }),
  };

  function makeTicket(overrides: Record<string, unknown> = {}) {
    return {
      _id: 'T1',
      _creationTime: Date.now(),
      eventId: 'E1',
      userId: 'U1',
      orderId: 'O1',
      status: 'valid',
      tier: 'regular',
      resolvedEvent: {
        _id: 'E1',
        _creationTime: Date.now(),
        title: 'Test Event',
        date: '2026-06-01',
        resaleEnabled: true,
        resaleFeePct: 4.2,
      },
      resaleSellerSettlement: {
        sellerPaidAmount: 2500,
        resaleFeeCents: 105,
        sellerRefundAmount: 2395,
        lostProcessingFeeCents: 103,
      },
      ...overrides,
    };
  }

  beforeEach(async () => {
    // Reset signals and mocks
    ticketsValue.set([]);
    ticketsIsLoading.set(false);
    ticketsError.set(undefined);
    pendingTransfersValue.set([]);
    authSettledSignal.set(true);
    availabilityByKey = {};
    resaleListingsByKey = {};
    vi.clearAllMocks();
    browserPlatformMock.writeClipboardText.mockResolvedValue(undefined);
    paymentServiceMock.getMyTicketPdf.mockResolvedValue(
      'data:application/pdf;base64,abc123',
    );
    vi.spyOn(toast, 'success').mockImplementation(() => '');
    vi.spyOn(toast, 'error').mockImplementation(() => '');

    convexClientMock.onUpdate = vi.fn(
      (query: unknown, args: unknown, onData: (value: unknown) => void) => {
        const eventIds = (args as {eventIds?: string[]} | undefined)?.eventIds;
        const source = isBatchAvailabilityQuery(query)
          ? availabilityByKey
          : resaleListingsByKey;
        // Emit on a microtask to mirror the real Convex client: injectQueries
        // registers the active subscription only after onUpdate returns, so a
        // synchronous first emission would be silently discarded.
        queueMicrotask(() => {
          if (!eventIds || eventIds.length === 0) {
            onData({});
            return;
          }
          const key = [...eventIds].sort().join(',');
          onData(source[key] ?? {});
        });
        return () => void 0;
      },
    );
    convexClientMock.client.onUpdate = convexClientMock.onUpdate;

    await TestBed.configureTestingModule({
      imports: [TicketsComponent],
      providers: [
        {provide: PaymentService, useValue: paymentServiceMock},
        {provide: AuthService, useValue: authServiceMock},
        {provide: ResaleService, useValue: resaleServiceMock},
        {provide: CONVEX, useValue: convexClientMock},
        {provide: BrowserPlatformService, useValue: browserPlatformMock},
        provideRouter([]),
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(TicketsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      ZardTicketsHarness,
    );
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should consume tickets from the service resource', () => {
    expect(component.tickets()).toEqual([]);
    expect(component.isLoading()).toBe(false);
  });

  it('should show empty state when no tickets are found', async () => {
    expect(await harness.getTicketCount()).toBe(0);
    expect(await harness.hasEmptyState()).toBe(true);
  });

  it('should show skeletons, not the empty state, during the optimistic activation window', async () => {
    // Route admitted on a cached credential: the tickets query has not
    // started (isLoading false, zero tickets) but auth has not settled.
    // Flashing "No tickets found" here would mislead a signed-in buyer.
    authSettledSignal.set(false);
    fixture.detectChanges();

    expect(await harness.hasEmptyState()).toBe(false);
    expect(await harness.hasLoadingSkeletons()).toBe(true);
  });

  it('should render ticket list when tickets are available', async () => {
    ticketsValue.set([
      makeTicket({_id: 'T1'}),
      makeTicket({_id: 'T2', eventId: 'E2'}),
    ]);
    fixture.detectChanges();

    expect(await harness.getTicketCount()).toBe(2);
    expect(await harness.hasEmptyState()).toBe(false);
  });

  it('should request availability with unique event IDs', async () => {
    ticketsValue.set([
      makeTicket({_id: 'T1', eventId: 'E1'}),
      makeTicket({_id: 'T2', eventId: 'E1'}),
      makeTicket({_id: 'T3', eventId: 'E2'}),
    ]);
    fixture.detectChanges();
    await fixture.whenStable();

    const call: unknown[] | undefined =
      convexClientMock.onUpdate.mock.calls.find(([q]: unknown[]) =>
        isBatchAvailabilityQuery(q),
      );
    expect(call).toBeDefined();
    const args = call![1] as FunctionArgs<
      typeof api.events.public.getBatchAvailability
    >;
    expect(args.eventIds).toEqual(['E1', 'E2']);
    expect(typeof args.now).toBe('number');
  });

  it('should copy ticket ID', () => {
    component.copyId('T1');
    expect(browserPlatformMock.writeClipboardText).toHaveBeenCalledWith('T1');
  });

  it('should show visible confirmation after copying ticket ID', async () => {
    component.copyId('T1');
    await fixture.whenStable();

    expect(toast.success).toHaveBeenCalledWith('Ticket ID copied.');
  });

  it('should show a visible error when copying ticket ID fails', async () => {
    browserPlatformMock.writeClipboardText.mockRejectedValueOnce(
      new Error('denied'),
    );

    component.copyId('T1');
    await fixture.whenStable();

    expect(toast.error).toHaveBeenCalledWith('Failed to copy ticket ID.');
  });

  it('should trigger ticket PDF download and show visible feedback', async () => {
    ticketsValue.set([makeTicket({_id: 'T1'})]);
    fixture.detectChanges();
    await fixture.whenStable();

    const card = await harness.getTicketCard(0);
    await card.clickDownloadPdf();
    await fixture.whenStable();

    expect(paymentServiceMock.getMyTicketPdf).toHaveBeenCalledWith('T1');
    expect(browserPlatformMock.navigateWithAnchor).toHaveBeenCalledWith(
      'data:application/pdf;base64,abc123',
      'ticket-T1.pdf',
    );
    expect(toast.success).toHaveBeenCalledWith('Ticket PDF download started.');
  });

  describe('resale - State B: eligible to list', () => {
    beforeEach(async () => {
      const key = 'E1';
      availabilityByKey[key] = {
        E1: {isSoldOut: false, resaleAvailable: 0, resaleEnabled: true},
      };
      resaleListingsByKey[key] = {
        E1: [],
      };

      ticketsValue.set([makeTicket()]);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    });

    it('should show List for Resale button when resale is enabled', async () => {
      const card = await harness.getTicketCard(0);
      expect(await card.hasListForResaleButton()).toBe(true);
    });

    it('should not show List for Resale for a ticket without an order', async () => {
      // A transferred ticket has no orderId: the platform does not sell it and
      // the resale settlement has nothing to refund.
      ticketsValue.set([makeTicket({orderId: undefined})]);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      const card = await harness.getTicketCard(0);
      expect(await card.hasListForResaleButton()).toBe(false);
    });

    it('should not show cancel button when no listing exists', async () => {
      const card = await harness.getTicketCard(0);
      expect(await card.hasCancelListingButton()).toBe(false);
    });

    it('should open a confirmation flow before listing', async () => {
      const card = await harness.getTicketCard(0);
      await card.clickListForResale();
      fixture.detectChanges();

      expect(await card.hasResaleConfirmationPanel()).toBe(true);
      await card.waitForConfirmResaleListingFocus();
      expect(await card.isConfirmResaleListingFocused()).toBe(true);
      expect(resaleServiceMock.listTicketForResale).not.toHaveBeenCalled();
    });

    it('should disclose seller payout math before listing', async () => {
      const card = await harness.getTicketCard(0);
      await card.clickListForResale();
      fixture.detectChanges();

      const disclosure = await card.getResaleSellerDisclosureText();
      expect(disclosure).toContain('Original ticket price');
      expect(disclosure).toContain('$25');
      expect(disclosure).toContain('4.2%');
      expect(disclosure).toContain('$1.05');
      expect(disclosure).toContain('$23.95');
      expect(disclosure).not.toContain('$1.03');
      const disclosureNote = await card.getResaleSellerDisclosureNoteText();
      expect(disclosureNote).toContain('$1.03');
    });

    it('should block resale confirmation when payout math is unavailable', async () => {
      ticketsValue.set([makeTicket({resaleSellerSettlement: undefined})]);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      const card = await harness.getTicketCard(0);
      await card.clickListForResale();
      fixture.detectChanges();

      expect(await card.getResaleSellerDisclosureText()).toBeNull();
      const unavailableText =
        await card.getResaleSellerDisclosureUnavailableText();
      expect(unavailableText).toContain("We can't calculate the resale payout");
      expect(await card.isConfirmResaleListingDisabled()).toBe(true);
      await card.clickConfirmResaleListing();
      await fixture.whenStable();
      expect(resaleServiceMock.listTicketForResale).not.toHaveBeenCalled();
    });

    it('should close the confirmation flow without listing', async () => {
      const card = await harness.getTicketCard(0);
      await card.clickListForResale();
      fixture.detectChanges();

      await card.clickCancelResaleFlow();
      fixture.detectChanges();

      expect(await card.hasResaleConfirmationPanel()).toBe(false);
      expect(resaleServiceMock.listTicketForResale).not.toHaveBeenCalled();
    });

    it('should call resaleService.listTicketForResale after confirmation', async () => {
      const card = await harness.getTicketCard(0);
      await card.clickListForResale();
      fixture.detectChanges();

      await card.clickConfirmResaleListing();
      await fixture.whenStable();

      expect(resaleServiceMock.listTicketForResale).toHaveBeenCalledWith('T1');
    });

    it('should show listed state immediately after successful confirmation', async () => {
      const card = await harness.getTicketCard(0);
      await card.clickListForResale();
      fixture.detectChanges();

      await card.clickConfirmResaleListing();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(await card.getStatusBadgeText()).toBe('LISTED');
      expect(await card.hasListForResaleButton()).toBe(false);
      expect(await card.hasCancelListingButton()).toBe(true);
    });

    it('should rely on realtime query updates instead of manual refresh', async () => {
      const card = await harness.getTicketCard(0);
      await card.clickListForResale();
      fixture.detectChanges();

      await card.clickConfirmResaleListing();
      await fixture.whenStable();
      expect(paymentServiceMock.triggerRefresh).not.toHaveBeenCalled();
    });

    it('should disable other resale entry buttons while a listing is in flight', async () => {
      let resolveListing!: (listingId: string) => void;
      resaleServiceMock.listTicketForResale.mockReturnValueOnce(
        new Promise<string>((resolve) => {
          resolveListing = resolve;
        }),
      );
      ticketsValue.set([
        makeTicket({_id: 'T1', eventId: 'E1'}),
        makeTicket({
          _id: 'T2',
          eventId: 'E2',
          resolvedEvent: {
            _id: 'E2',
            _creationTime: Date.now(),
            title: 'Second Event',
            date: '2026-06-02',
            resaleEnabled: true,
          },
        }),
      ]);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      const firstCard = await harness.getTicketCard(0);
      const secondCard = await harness.getTicketCard(1);
      await firstCard.clickListForResale();
      fixture.detectChanges();
      await firstCard.clickConfirmResaleListing();
      fixture.detectChanges();

      expect(await secondCard.isListForResaleDisabled()).toBe(true);

      resolveListing('listing-1');
      await fixture.whenStable();
      fixture.detectChanges();
    });
  });

  describe('transfer', () => {
    function makePendingTransfer(overrides: Record<string, unknown> = {}) {
      return {
        transferId: 'TR1',
        ticketId: 'T1',
        eventId: 'E1',
        eventTitle: 'Test Event',
        recipientEmail: 'friend@example.com',
        activateAt: Date.now() + 60_000,
        ...overrides,
      };
    }

    async function openTransferPanel() {
      const card = await harness.getTicketCard(0);
      await card.clickTransferButton();
      fixture.detectChanges();
      return card;
    }

    beforeEach(async () => {
      availabilityByKey['E1'] = {
        E1: {isSoldOut: false, resaleAvailable: 0, resaleEnabled: true},
      };
      resaleListingsByKey['E1'] = {E1: []};

      ticketsValue.set([makeTicket()]);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    });

    it('should show a transfer button for a valid ticket', async () => {
      const card = await harness.getTicketCard(0);
      expect(await card.hasTransferButton()).toBe(true);
    });

    it('should open the transfer panel from the transfer button', async () => {
      const card = await openTransferPanel();
      expect(await card.hasTransferPanel()).toBe(true);
    });

    it('should focus the email input when the transfer panel opens', async () => {
      const card = await openTransferPanel();
      await waitForHarnessCondition(() => card.isTransferEmailInputFocused(), {
        description: 'transfer email input focus',
      });
      expect(await card.isTransferEmailInputFocused()).toBe(true);
    });

    it('should reject a blank recipient email', async () => {
      const card = await openTransferPanel();
      await card.clickValidateTransferRecipient();
      fixture.detectChanges();

      expect(await card.getTransferErrorText()).toContain(
        'Enter a recipient email',
      );
      expect(await card.hasTransferConfirmationPanel()).toBe(false);
    });

    it('should reject a malformed recipient email', async () => {
      const card = await openTransferPanel();
      await card.enterTransferEmail('not-an-email');
      fixture.detectChanges();
      await card.clickValidateTransferRecipient();
      fixture.detectChanges();

      expect(await card.getTransferErrorText()).toContain(
        'Enter a valid email',
      );
      expect(await card.hasTransferConfirmationPanel()).toBe(false);
    });

    it('should show a confirmation with the typed email only', async () => {
      const card = await openTransferPanel();
      await card.enterTransferEmail('friend@example.com');
      fixture.detectChanges();
      await card.clickValidateTransferRecipient();
      fixture.detectChanges();

      const text = await card.getTransferConfirmationText();
      expect(text).toContain('friend@example.com');
      expect(await card.hasTransferConfirmationPanel()).toBe(true);
      expect(paymentServiceMock.initiateTransfer).not.toHaveBeenCalled();
    });

    it('should focus the confirm button when the confirmation opens', async () => {
      const card = await openTransferPanel();
      await card.enterTransferEmail('friend@example.com');
      fixture.detectChanges();
      await card.clickValidateTransferRecipient();
      fixture.detectChanges();

      await waitForHarnessCondition(
        () => card.isTransferConfirmButtonFocused(),
        {description: 'transfer confirm button focus'},
      );
      expect(await card.isTransferConfirmButtonFocused()).toBe(true);
    });

    it('should focus the validate button when the confirmation is dismissed', async () => {
      const card = await openTransferPanel();
      await card.enterTransferEmail('friend@example.com');
      fixture.detectChanges();
      await card.clickValidateTransferRecipient();
      fixture.detectChanges();
      await card.clickCancelTransferConfirmation();
      fixture.detectChanges();

      await waitForHarnessCondition(
        () => card.isTransferValidateButtonFocused(),
        {description: 'transfer validate button focus'},
      );
      expect(await card.isTransferValidateButtonFocused()).toBe(true);
    });

    it('should call initiateTransfer after confirmation', async () => {
      const card = await openTransferPanel();
      await card.enterTransferEmail('friend@example.com');
      fixture.detectChanges();
      await card.clickValidateTransferRecipient();
      fixture.detectChanges();
      await card.clickConfirmTransfer();
      await fixture.whenStable();

      expect(paymentServiceMock.initiateTransfer).toHaveBeenCalledWith(
        'T1',
        'friend@example.com',
      );
    });

    it('should close the panel and show a receipt toast after a successful transfer', async () => {
      const card = await openTransferPanel();
      await card.enterTransferEmail('friend@example.com');
      fixture.detectChanges();
      await card.clickValidateTransferRecipient();
      fixture.detectChanges();
      await card.clickConfirmTransfer();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(await card.hasTransferPanel()).toBe(false);
      expect(toast.success).toHaveBeenCalled();
    });

    it('should close the transfer panel from the cancel button', async () => {
      const card = await openTransferPanel();
      await card.clickCancelTransferFlow();
      fixture.detectChanges();

      expect(await card.hasTransferPanel()).toBe(false);
      expect(await card.hasTransferButton()).toBe(true);
    });

    it('should focus the trigger when the transfer panel closes', async () => {
      const card = await openTransferPanel();
      await card.clickCancelTransferFlow();
      fixture.detectChanges();

      await waitForHarnessCondition(() => card.isTransferTriggerFocused(), {
        description: 'transfer trigger focus',
      });
      expect(await card.isTransferTriggerFocused()).toBe(true);
    });

    it('should show the backend rejection message on send failure', async () => {
      paymentServiceMock.initiateTransfer.mockRejectedValueOnce(
        new Error(
          'Transfer failed. The recipient needs a Braket account that can access this event.',
        ),
      );
      const card = await openTransferPanel();
      await card.enterTransferEmail('friend@example.com');
      fixture.detectChanges();
      await card.clickValidateTransferRecipient();
      fixture.detectChanges();
      await card.clickConfirmTransfer();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(await card.getTransferErrorText()).toContain(
        'recipient needs a Braket account',
      );
      expect(await card.hasTransferPanel()).toBe(true);
    });

    it('should show the pending banner with the email and an undo button', async () => {
      pendingTransfersValue.set([makePendingTransfer()]);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      const card = await harness.getTicketCard(0);
      expect(await card.hasPendingTransferBanner()).toBe(true);
      expect(await card.hasUndoTransferButton()).toBe(true);
      const text = await card.getPendingTransferBannerText();
      expect(text).toContain('friend@example.com');
      expect(text).toContain('Undo available until');
    });

    it('should stop offering undo at activateAt while the row is still pending', async () => {
      pendingTransfersValue.set([
        makePendingTransfer({activateAt: Date.now() - 10_000}),
      ]);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      const card = await harness.getTicketCard(0);
      expect(await card.hasPendingTransferBanner()).toBe(true);
      expect(await card.hasUndoTransferButton()).toBe(false);
      expect(await card.getPendingTransferBannerText()).toContain(
        'undo window has closed',
      );
    });

    it('should flip undo at activateAt when the ticker reaches it', async () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
        pendingTransfersValue.set([
          makePendingTransfer({activateAt: Date.now() + 5000}),
        ]);
        fixture.detectChanges();
        TestBed.tick();
        fixture.detectChanges();

        const card = await harness.getTicketCard(0);
        expect(await card.hasUndoTransferButton()).toBe(true);

        await vi.advanceTimersByTimeAsync(5000);
        TestBed.tick();
        fixture.detectChanges();

        expect(await card.hasUndoTransferButton()).toBe(false);
        expect(await card.hasPendingTransferBanner()).toBe(true);
        expect(await card.getPendingTransferBannerText()).toContain(
          'undo window has closed',
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('should hide the transfer button while a transfer is pending', async () => {
      pendingTransfersValue.set([makePendingTransfer()]);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      const card = await harness.getTicketCard(0);
      expect(await card.hasTransferButton()).toBe(false);
    });

    it('should hide the resale button while the transfer panel is open', async () => {
      const card = await openTransferPanel();
      expect(await card.hasListForResaleButton()).toBe(false);
    });

    it('should hide the resale button while a transfer is pending', async () => {
      pendingTransfersValue.set([makePendingTransfer()]);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      const card = await harness.getTicketCard(0);
      expect(await card.hasListForResaleButton()).toBe(false);
    });

    it('should call undoTransfer from the banner', async () => {
      pendingTransfersValue.set([makePendingTransfer()]);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      const card = await harness.getTicketCard(0);
      await card.clickUndoTransfer();
      await fixture.whenStable();

      expect(paymentServiceMock.undoTransfer).toHaveBeenCalledWith('TR1');

      pendingTransfersValue.set([]);
      fixture.detectChanges();
      expect(await card.hasPendingTransferBanner()).toBe(false);
    });

    it('should start a second undo while the first is in flight', async () => {
      let resolveFirst!: () => void;
      paymentServiceMock.undoTransfer.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          resolveFirst = resolve;
        }),
      );
      paymentServiceMock.undoTransfer.mockResolvedValueOnce(undefined);
      ticketsValue.set([makeTicket({_id: 'T1'}), makeTicket({_id: 'T2'})]);
      pendingTransfersValue.set([
        makePendingTransfer({transferId: 'TR1', ticketId: 'T1'}),
        makePendingTransfer({transferId: 'TR2', ticketId: 'T2'}),
      ]);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      const firstCard = await harness.getTicketCard(0);
      const secondCard = await harness.getTicketCard(1);
      await firstCard.clickUndoTransfer();
      await secondCard.clickUndoTransfer();
      await fixture.whenStable();

      expect(paymentServiceMock.undoTransfer).toHaveBeenCalledWith('TR1');
      expect(paymentServiceMock.undoTransfer).toHaveBeenCalledWith('TR2');

      resolveFirst();
      await fixture.whenStable();
    });
  });

  describe('resale - State A: resale not enabled', () => {
    it('should not show resale button when event has resale disabled', async () => {
      ticketsValue.set([
        makeTicket({
          resolvedEvent: {
            _id: 'E1',
            _creationTime: Date.now(),
            title: 'Test Event',
            date: '2026-06-01',
            resaleEnabled: false,
          },
        }),
      ]);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      const card = await harness.getTicketCard(0);
      expect(await card.hasListForResaleButton()).toBe(false);
    });
  });

  describe('resale - non-valid tickets', () => {
    it('should not show List for Resale for used tickets', async () => {
      ticketsValue.set([makeTicket({status: 'used'})]);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      const card = await harness.getTicketCard(0);
      expect(await card.hasListForResaleButton()).toBe(false);
    });
  });

  describe('error state', () => {
    it('should show error state when tickets query errors', async () => {
      ticketsError.set(new Error('Network failure'));
      fixture.detectChanges();

      expect(await harness.hasErrorState()).toBe(true);
      expect(await harness.hasEmptyState()).toBe(false);
      expect(await harness.getTicketCount()).toBe(0);
    });

    it('should not show error state when there is no error', async () => {
      ticketsValue.set([makeTicket()]);
      fixture.detectChanges();

      expect(await harness.hasErrorState()).toBe(false);
    });

    it('should return empty tickets array and set hasLoadError when in error state', () => {
      ticketsError.set(new Error('Server error'));
      fixture.detectChanges();

      expect(component.tickets()).toEqual([]);
      expect(component.hasLoadError()).toBe(true);
    });

    it('should set hasLoadError when an availability chunk subscription errors', async () => {
      // Route the getBatchAvailability subscription to its error callback while
      // leaving resale subscriptions healthy — a single errored chunk must
      // surface the branded error state. Emit on a microtask so injectQueries
      // has registered the active subscription (real Convex never emits
      // synchronously from onUpdate).
      convexClientMock.onUpdate = vi.fn(
        (
          query: unknown,
          _args: unknown,
          onData: (value: unknown) => void,
          onError?: (err: Error) => void,
        ) => {
          if (isBatchAvailabilityQuery(query)) {
            queueMicrotask(() =>
              onError?.(new Error('availability sync failed')),
            );
            return () => void 0;
          }
          onData({});
          return () => void 0;
        },
      );
      convexClientMock.client.onUpdate = convexClientMock.onUpdate;

      ticketsValue.set([makeTicket()]);
      fixture.detectChanges();
      await fixture.whenStable();
      await Promise.resolve();
      fixture.detectChanges();

      expect(component.hasLoadError()).toBe(true);
      expect(await harness.hasErrorState()).toBe(true);
      expect(await harness.getTicketCount()).toBe(0);
    });
  });
});
