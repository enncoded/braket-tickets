import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {TicketsComponent} from './tickets.component';
import {PaymentService} from '@/features/tickets/services/payment.service';
import {AuthService} from '@/core/services/auth.service';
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
    confirmTransfer: vi.fn().mockResolvedValue('transfer-1'),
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

  let availabilityByKey: Record<string, Record<string, unknown>>;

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
      },
      ...overrides,
    };
  }

  beforeEach(async () => {
    // Reset signals and mocks
    ticketsValue.set([]);
    ticketsIsLoading.set(false);
    ticketsError.set(undefined);
    authSettledSignal.set(true);
    availabilityByKey = {};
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
        const source = availabilityByKey;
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

  describe('transfer', () => {
    async function openTransferPanel() {
      const card = await harness.getTicketCard(0);
      await card.clickTransferButton();
      fixture.detectChanges();
      return card;
    }

    async function openTransferConfirmation(email = 'friend@example.com') {
      const card = await openTransferPanel();
      await card.enterTransferEmail(email);
      fixture.detectChanges();
      await card.clickValidateTransferRecipient();
      fixture.detectChanges();
      return card;
    }

    beforeEach(async () => {
      availabilityByKey['E1'] = {
        E1: {isSoldOut: false},
      };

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

    it('should reject a blank recipient email without opening the dialog', async () => {
      const card = await openTransferPanel();
      await card.clickValidateTransferRecipient();
      fixture.detectChanges();

      expect(await card.getTransferErrorText()).toContain(
        'Enter a recipient email',
      );
      expect(await harness.hasTransferConfirmationDialog()).toBe(false);
    });

    it('should reject a malformed recipient email without opening the dialog', async () => {
      const card = await openTransferPanel();
      await card.enterTransferEmail('not-an-email');
      fixture.detectChanges();
      await card.clickValidateTransferRecipient();
      fixture.detectChanges();

      expect(await card.getTransferErrorText()).toContain(
        'Enter a valid email',
      );
      expect(await harness.hasTransferConfirmationDialog()).toBe(false);
    });

    it('should open a labelled modal with the exact irreversible-transfer copy', async () => {
      await openTransferConfirmation();

      expect(await harness.hasTransferConfirmationDialog()).toBe(true);
      expect(await harness.getTransferConfirmationText()).toContain(
        'Are you sure you want to transfer your ticket to',
      );
      expect(await harness.getTransferConfirmationText()).toContain(
        'friend@example.com',
      );
      expect(await harness.getTransferConfirmationText()).toContain(
        'You cannot undo this!',
      );
      expect(await harness.isTransferDialogLabelled()).toBe(true);
      expect(await harness.isTransferDialogModal()).toBe(true);
      expect(await harness.hasTransferDialogFocusTrap()).toBe(true);
      expect(paymentServiceMock.confirmTransfer).not.toHaveBeenCalled();
    });

    it('should focus the cancel button when the dialog opens', async () => {
      await openTransferConfirmation();

      await waitForHarnessCondition(
        () => harness.isTransferDialogCancelFocused(),
        {description: 'transfer dialog cancel focus'},
      );
      expect(await harness.isTransferDialogCancelFocused()).toBe(true);
    });

    it('should cancel the dialog without transferring and restore focus', async () => {
      const card = await openTransferConfirmation();
      await harness.clickCancelTransferDialog();
      fixture.detectChanges();

      expect(await harness.hasTransferConfirmationDialog()).toBe(false);
      expect(paymentServiceMock.confirmTransfer).not.toHaveBeenCalled();
      expect(await card.hasTransferPanel()).toBe(true);
      await waitForHarnessCondition(
        () => card.isTransferValidateButtonFocused(),
        {description: 'transfer validate button focus'},
      );
      expect(await card.isTransferValidateButtonFocused()).toBe(true);
    });

    it('should cancel on Escape without transferring', async () => {
      await openTransferConfirmation();
      await harness.pressEscapeOnTransferDialog();
      fixture.detectChanges();

      expect(await harness.hasTransferConfirmationDialog()).toBe(false);
      expect(paymentServiceMock.confirmTransfer).not.toHaveBeenCalled();
    });

    it('should call confirmTransfer after confirmation and close the dialog', async () => {
      await openTransferConfirmation();
      await harness.clickConfirmTransferDialog();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(paymentServiceMock.confirmTransfer).toHaveBeenCalledWith(
        'T1',
        'friend@example.com',
      );
      expect(await harness.hasTransferConfirmationDialog()).toBe(false);
    });

    it('should show a success note naming the recipient after the transfer', async () => {
      await openTransferConfirmation();
      await harness.clickConfirmTransferDialog();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(await harness.hasTransferSuccess()).toBe(true);
      const text = await harness.getTransferSuccessText();
      expect(text).toContain('Ticket sent to');
      expect(text).toContain('friend@example.com');
      expect(text).not.toContain('undo');
      expect(toast.success).toHaveBeenCalledWith(
        'Ticket sent to friend@example.com.',
      );
    });

    it('should leave the list once the ticket moves', async () => {
      await openTransferConfirmation();
      await harness.clickConfirmTransferDialog();
      await fixture.whenStable();

      // The tickets query is reactive; the sender's card disappears when the
      // backend read refreshes.
      ticketsValue.set([]);
      fixture.detectChanges();

      expect(await harness.getTicketCount()).toBe(0);
      expect(await harness.hasEmptyState()).toBe(true);
      expect(await harness.hasTransferSuccess()).toBe(true);
    });

    it('should show the backend rejection, keep the panel and close the dialog on failure', async () => {
      paymentServiceMock.confirmTransfer.mockRejectedValueOnce(
        new Error(
          'Transfer failed. The recipient needs a Braket account that can access this event.',
        ),
      );
      const card = await openTransferConfirmation();
      await harness.clickConfirmTransferDialog();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(await harness.hasTransferConfirmationDialog()).toBe(false);
      expect(await card.getTransferErrorText()).toContain(
        'recipient needs a Braket account',
      );
      expect(await card.hasTransferPanel()).toBe(true);
      expect(await harness.hasTransferSuccess()).toBe(false);
    });

    it('should disable the dialog buttons while the transfer is in flight', async () => {
      let resolveTransfer!: (transferId: string) => void;
      paymentServiceMock.confirmTransfer.mockReturnValueOnce(
        new Promise<string>((resolve) => {
          resolveTransfer = resolve;
        }),
      );
      await openTransferConfirmation();

      await harness.clickConfirmTransferDialog();
      fixture.detectChanges();

      expect(await harness.isTransferDialogConfirmDisabled()).toBe(true);
      expect(await harness.hasTransferSuccess()).toBe(false);

      resolveTransfer('transfer-1');
      await fixture.whenStable();
      fixture.detectChanges();
      expect(await harness.hasTransferSuccess()).toBe(true);
    });

    it('should dismiss the success note', async () => {
      await openTransferConfirmation();
      await harness.clickConfirmTransferDialog();
      await fixture.whenStable();
      fixture.detectChanges();

      await harness.clickDismissTransferSuccess();
      fixture.detectChanges();

      expect(await harness.hasTransferSuccess()).toBe(false);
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
      // Route the getBatchAvailability subscription to its error callback — a
      // single errored chunk must surface the branded error state. Emit on a
      // microtask so injectQueries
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
