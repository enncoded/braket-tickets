import {describe, it, expect, beforeEach} from 'vitest';
import {
  ChangeDetectionStrategy,
  Component,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import {TestBed, type ComponentFixture} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {
  TicketTransferControlsComponent,
  type TicketTransferConfirmation,
} from './ticket-transfer-controls.component';
import {TicketTransferControlsHarness} from './ticket-transfer-controls.component.harness';
import {ticketTransferUndoWindowMinutes} from '@shared/domain/ticket-transfer';
import {
  type PendingTicketTransfer,
  type Ticket,
} from '../../models/ticket.model';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-ticket-transfer-controls
    [ticket]="ticket()"
    [isOpen]="isOpen()"
    [email]="email()"
    [error]="error()"
    [confirmation]="confirmation()"
    [isTransferring]="isTransferring()"
    [isBusy]="isBusy()"
    [pendingTransfer]="pendingTransfer()"
    [now]="now()"
    [undoingTransferIds]="undoingTransferIds()"
    (openRequested)="opened = opened + 1"
    (closeRequested)="closed = closed + 1"
    (emailChange)="lastEmail = $event"
    (validateRequested)="validated = validated + 1"
    (confirmRequested)="confirmed = confirmed + 1"
    (clearConfirmationRequested)="cleared = cleared + 1"
    (undoRequested)="lastUndone = $event"
  />`,
  imports: [TicketTransferControlsComponent],
})
class TestHostComponent {
  readonly ticket = signal<Ticket>({_id: 'T1'} as Ticket);
  readonly isOpen = signal(false);
  readonly email = signal('');
  readonly error = signal<string | null>(null);
  readonly confirmation = signal<TicketTransferConfirmation | null>(null);
  readonly isTransferring = signal(false);
  readonly isBusy = signal(false);
  readonly pendingTransfer = signal<PendingTicketTransfer | null>(null);
  readonly now = signal(Date.now());
  readonly undoingTransferIds = signal<ReadonlySet<string>>(new Set());

  opened = 0;
  closed = 0;
  validated = 0;
  confirmed = 0;
  cleared = 0;
  lastEmail = '';
  lastUndone: PendingTicketTransfer | null = null;
}

describe('TicketTransferControlsComponent', () => {
  let fixture: ComponentFixture<TestHostComponent>;
  let host: TestHostComponent;
  let harness: TicketTransferControlsHarness;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TestHostComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();

    fixture = TestBed.createComponent(TestHostComponent);
    host = fixture.componentInstance;
    fixture.detectChanges();
    harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      TicketTransferControlsHarness,
    );
  });

  it('shows the open button and emits openRequested when closed', async () => {
    expect(await harness.hasOpenButton()).toBe(true);
    expect(await harness.hasPanel()).toBe(false);

    await harness.clickOpenButton();
    expect(host.opened).toBe(1);
  });

  it('disables the open button while busy', async () => {
    host.isBusy.set(true);
    fixture.detectChanges();

    expect(await harness.isOpenButtonDisabled()).toBe(true);
  });

  it('shows the panel, forwards email input and emits validateRequested', async () => {
    host.isOpen.set(true);
    fixture.detectChanges();

    expect(await harness.hasPanel()).toBe(true);
    await harness.enterEmail('friend@example.com');
    expect(host.lastEmail).toBe('friend@example.com');
    expect(await harness.getEmailInputValue()).toBe('friend@example.com');

    await harness.clickValidate();
    expect(host.validated).toBe(1);
  });

  it('emits validateRequested when Enter is pressed in the email input', async () => {
    host.isOpen.set(true);
    fixture.detectChanges();
    await harness.enterEmail('friend@example.com');
    await harness.pressEnterInEmail();

    expect(host.validated).toBe(1);
  });

  it('shows the error text', async () => {
    host.isOpen.set(true);
    host.error.set('Enter a valid email address.');
    fixture.detectChanges();

    expect(await harness.getErrorText()).toBe('Enter a valid email address.');
  });

  it('shows the confirmation for the matching ticket and emits confirm', async () => {
    host.isOpen.set(true);
    host.confirmation.set({
      ticketId: 'T1',
      recipientEmail: 'friend@example.com',
    });
    fixture.detectChanges();

    expect(await harness.hasConfirmationPanel()).toBe(true);
    expect(await harness.getConfirmationText()).toContain('friend@example.com');

    await harness.clickConfirm();
    expect(host.confirmed).toBe(1);
    await harness.clickCancelConfirmation();
    expect(host.cleared).toBe(1);
  });

  it('derives the undo-window copy from the shared constant', async () => {
    host.isOpen.set(true);
    host.confirmation.set({
      ticketId: 'T1',
      recipientEmail: 'friend@example.com',
    });
    fixture.detectChanges();

    const text = await harness.getConfirmationText();
    expect(text).toContain(`${ticketTransferUndoWindowMinutes()} minutes`);
  });

  it('ignores a confirmation for a different ticket', async () => {
    host.isOpen.set(true);
    host.confirmation.set({
      ticketId: 'T2',
      recipientEmail: 'friend@example.com',
    });
    fixture.detectChanges();

    expect(await harness.hasConfirmationPanel()).toBe(false);
  });

  it('disables the send button while transferring', async () => {
    host.isOpen.set(true);
    host.isTransferring.set(true);
    host.confirmation.set({
      ticketId: 'T1',
      recipientEmail: 'friend@example.com',
    });
    fixture.detectChanges();

    expect(await harness.isConfirmDisabled()).toBe(true);
  });

  it('emits closeRequested from the cancel flow', async () => {
    host.isOpen.set(true);
    fixture.detectChanges();

    await harness.clickCancelFlow();
    expect(host.closed).toBe(1);
  });

  describe('pending transfer', () => {
    const pending = {
      transferId: 'TR1',
      ticketId: 'T1',
      eventId: 'E1',
      eventTitle: 'Test Event',
      recipientEmail: 'friend@example.com',
      activateAt: Date.now() + 60_000,
    } as PendingTicketTransfer;

    it('shows the banner with the email and an undo button', async () => {
      host.pendingTransfer.set(pending);
      fixture.detectChanges();

      expect(await harness.hasPendingTransferBanner()).toBe(true);
      expect(await harness.hasUndoTransferButton()).toBe(true);
      const text = await harness.getPendingTransferBannerText();
      expect(text).toContain('friend@example.com');
      expect(text).toContain('Undo available until');
      expect(await harness.hasPanel()).toBe(false);
      expect(await harness.hasOpenButton()).toBe(false);
    });

    it('emits the pending transfer when undo is clicked', async () => {
      host.pendingTransfer.set(pending);
      fixture.detectChanges();

      await harness.clickUndoTransfer();
      expect(host.lastUndone).toEqual(pending);
    });

    it('hides the undo button once the deadline passes', async () => {
      host.pendingTransfer.set({...pending, activateAt: Date.now() - 1000});
      host.now.set(Date.now());
      fixture.detectChanges();

      expect(await harness.hasPendingTransferBanner()).toBe(true);
      expect(await harness.hasUndoTransferButton()).toBe(false);
      expect(await harness.getPendingTransferBannerText()).toContain(
        'undo window has closed',
      );
    });

    it('disables undo for its own transfer while that undo is in flight', async () => {
      host.pendingTransfer.set(pending);
      host.undoingTransferIds.set(new Set(['TR1']));
      fixture.detectChanges();

      expect(await harness.isUndoTransferDisabled()).toBe(true);
    });

    it('leaves undo enabled when a different transfer is undoing', async () => {
      host.pendingTransfer.set(pending);
      host.undoingTransferIds.set(new Set(['TR2']));
      fixture.detectChanges();

      expect(await harness.isUndoTransferDisabled()).toBe(false);
    });
  });
});
