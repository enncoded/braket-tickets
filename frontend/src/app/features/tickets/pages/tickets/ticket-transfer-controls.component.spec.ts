import {describe, it, expect, beforeEach} from 'vitest';
import {
  ChangeDetectionStrategy,
  Component,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import {TestBed, type ComponentFixture} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {TicketTransferControlsComponent} from './ticket-transfer-controls.component';
import {TicketTransferControlsHarness} from './ticket-transfer-controls.component.harness';
import {type Ticket} from '../../models/ticket.model';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-ticket-transfer-controls
    [ticket]="ticket()"
    [isOpen]="isOpen()"
    [email]="email()"
    [error]="error()"
    [isTransferring]="isTransferring()"
    [isBusy]="isBusy()"
    (openRequested)="opened = opened + 1"
    (closeRequested)="closed = closed + 1"
    (emailChange)="lastEmail = $event"
    (validateRequested)="validated = validated + 1"
  />`,
  imports: [TicketTransferControlsComponent],
})
class TestHostComponent {
  readonly ticket = signal<Ticket>({_id: 'T1'} as Ticket);
  readonly isOpen = signal(false);
  readonly email = signal('');
  readonly error = signal<string | null>(null);
  readonly isTransferring = signal(false);
  readonly isBusy = signal(false);

  opened = 0;
  closed = 0;
  validated = 0;
  lastEmail = '';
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

  it('emits closeRequested from the cancel flow', async () => {
    host.isOpen.set(true);
    fixture.detectChanges();

    await harness.clickCancelFlow();
    expect(host.closed).toBe(1);
  });
});
