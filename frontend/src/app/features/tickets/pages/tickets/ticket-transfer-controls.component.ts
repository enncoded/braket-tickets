import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {ZardInputDirective} from '@ui/components/primitives/input/input.directive';
import {ticketTransferUndoWindowMinutes} from '@shared/domain/ticket-transfer';

import {
  type PendingTicketTransfer,
  type Ticket,
} from '../../models/ticket.model';

/** The address a sender confirmed, shown back to them before the send. */
export interface TicketTransferConfirmation {
  ticketId: string;
  recipientEmail: string;
}

function safeTicketId(ticketId: string): string {
  return ticketId.replace(/[^A-Za-z0-9_-]/g, '-');
}

export function transferTriggerId(ticketId: string): string {
  return `ticket-transfer-open-${safeTicketId(ticketId)}`;
}

export function transferEmailInputId(ticketId: string): string {
  return `ticket-transfer-email-${safeTicketId(ticketId)}`;
}

export function transferConfirmButtonId(ticketId: string): string {
  return `ticket-transfer-confirm-${safeTicketId(ticketId)}`;
}

export function transferValidateButtonId(ticketId: string): string {
  return `ticket-transfer-validate-${safeTicketId(ticketId)}`;
}

@Component({
  selector: 'app-ticket-transfer-controls',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ZardButtonComponent, ZardIconComponent, ZardInputDirective],
  template: `
    @if (pendingTransfer(); as pending) {
      <div
        data-testid="pending-transfer-banner"
        class="mt-4 w-full space-y-2 rounded-lg border border-warning/30 bg-warning/10 p-3"
      >
        <div class="flex items-start gap-2">
          <z-icon zType="send" class="mt-0.5 shrink-0 text-warning" />
          <div class="min-w-0" role="status" aria-live="polite">
            <p class="font-mono text-xs tracking-widest text-warning uppercase">
              Transfer pending
            </p>
            <p class="mt-1 text-xs leading-relaxed text-muted-foreground">
              @if (isUndoAvailable()) {
                Undo available until {{ formatDeadline(pending.activateAt) }}.
                After that the ticket moves to {{ pending.recipientEmail }}.
              } @else {
                The undo window has closed. The ticket is moving to
                {{ pending.recipientEmail }}.
              }
            </p>
          </div>
        </div>
        @if (isUndoAvailable()) {
          <button
            type="button"
            z-button
            zType="outline"
            class="min-h-11 w-full border-warning/40 font-mono text-xs tracking-widest text-warning uppercase hover:bg-warning/10"
            data-testid="ticket-undo-transfer"
            aria-label="Undo ticket transfer"
            [zDisabled]="isUndoing()"
            [attr.aria-busy]="isUndoing()"
            (click)="undoRequested.emit(pending)"
          >
            @if (isUndoing()) {
              <z-icon zType="loader-circle" class="animate-spin" />
              Undoing...
            } @else {
              <z-icon zType="arrow-left" class="mr-2" />
              Undo transfer
            }
          </button>
        }
      </div>
    } @else if (isOpen()) {
      <div
        class="animate-in fade-in slide-in-from-bottom-2 relative mt-4 w-full overflow-hidden rounded border border-primary/25 bg-card/95 text-left duration-200 dark:bg-card/85"
        data-testid="transfer-panel"
        role="region"
        aria-label="Transfer ticket"
      >
        <div
          class="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-primary/70 to-transparent"
        ></div>

        <div
          class="border-b border-primary/15 bg-primary/5 px-4 py-3 dark:bg-primary/10"
        >
          <div class="flex items-start gap-3">
            <z-icon zType="send" class="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <div class="min-w-0">
              <p
                class="font-mono text-xs tracking-widest text-primary uppercase"
              >
                Transfer ticket
              </p>
              <p class="mt-1 text-xs leading-relaxed text-muted-foreground">
                Send this ticket to another member. It stays yours for
                {{ undoWindowMinutes }} minutes, and you can undo until then.
              </p>
            </div>
          </div>
        </div>

        <div class="p-4">
          <div class="space-y-3">
            <label
              class="block font-mono text-2xs tracking-widest text-muted-foreground uppercase"
              [attr.for]="emailInputId()"
            >
              Recipient email
            </label>
            <input
              zInput
              type="email"
              autocomplete="email"
              placeholder="friend@example.com"
              class="w-full border-primary/20 bg-background/80 font-sans text-sm"
              data-testid="transfer-email-input"
              [id]="emailInputId()"
              [value]="email()"
              [attr.aria-invalid]="hasError()"
              [attr.aria-describedby]="hasError() ? errorId() : null"
              (input)="onEmailInput($event)"
              (keydown.enter)="onEmailEnter($event)"
            />
            @if (hasError()) {
              <p
                class="rounded border border-destructive/30 bg-destructive/10 px-3 py-2 font-mono text-2xs leading-relaxed text-destructive-text"
                data-testid="transfer-error"
                [id]="errorId()"
                role="alert"
              >
                {{ error() }}
              </p>
            }

            @if (isConfirming()) {
              <div
                class="mt-4 rounded-lg border border-warning/40 bg-warning/10 p-3"
                data-testid="transfer-confirmation-panel"
                role="region"
                aria-label="Confirm ticket transfer"
                aria-live="polite"
              >
                <div class="flex items-start gap-2">
                  <z-icon
                    zType="triangle-alert"
                    class="mt-0.5 h-4 w-4 shrink-0 text-warning"
                  />
                  <div class="min-w-0">
                    <p
                      class="font-mono text-xs tracking-widest text-warning uppercase"
                    >
                      Confirm transfer
                    </p>
                    <p
                      class="mt-1 text-xs leading-relaxed text-muted-foreground"
                    >
                      Send this ticket to
                      <span class="font-medium break-all text-foreground">{{
                        confirmation()?.recipientEmail
                      }}</span>? It stays yours for {{ undoWindowMinutes }}
                      minutes. After that it moves to them and your current QR
                      code stops working.
                    </p>
                  </div>
                </div>
                <div class="mt-3 grid gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    z-button
                    zType="default"
                    class="min-h-11 font-mono text-xs tracking-widest uppercase"
                    data-testid="transfer-confirm-button"
                    [id]="confirmButtonId()"
                    [zDisabled]="isTransferring()"
                    [attr.aria-busy]="isTransferring()"
                    (click)="confirmRequested.emit()"
                  >
                    @if (isTransferring()) {
                      <z-icon zType="loader-circle" class="mr-2 animate-spin" />
                      Sending...
                    } @else {
                      Send ticket
                    }
                  </button>
                  <button
                    type="button"
                    z-button
                    zType="outline"
                    class="min-h-11 border-border/60 font-mono text-xs tracking-widest text-muted-foreground uppercase hover:text-foreground"
                    data-testid="transfer-cancel-confirmation"
                    [zDisabled]="isTransferring()"
                    (click)="clearConfirmationRequested.emit()"
                  >
                    Not yet
                  </button>
                </div>
              </div>
            }
          </div>
          @if (!isConfirming()) {
            <div class="mt-4 grid gap-2 sm:grid-cols-2">
              <button
                type="button"
                z-button
                zType="default"
                class="min-h-11 font-mono text-xs tracking-widest uppercase"
                data-testid="transfer-validate-button"
                [id]="validateButtonId()"
                [zDisabled]="isTransferring()"
                (click)="validateRequested.emit()"
              >
                Check recipient
              </button>
              <button
                type="button"
                z-button
                zType="outline"
                class="min-h-11 border-border/60 font-mono text-xs tracking-widest text-muted-foreground uppercase hover:text-foreground"
                data-testid="transfer-cancel-flow"
                [zDisabled]="isTransferring()"
                (click)="closeRequested.emit()"
              >
                Cancel
              </button>
            </div>
          }
        </div>
      </div>
    } @else {
      <button
        type="button"
        z-button
        zType="outline"
        class="mt-3 min-h-11 w-full border-border/50 font-mono text-xs tracking-widest text-muted-foreground uppercase hover:text-foreground"
        data-testid="ticket-transfer-open"
        [id]="triggerId()"
        aria-label="Transfer this ticket"
        [zDisabled]="isBusy()"
        (click)="openRequested.emit()"
      >
        <z-icon zType="send" class="mr-2 h-4 w-4" />
        Transfer ticket
      </button>
    }
  `,
})
export class TicketTransferControlsComponent {
  readonly ticket = input.required<Ticket>();
  readonly isOpen = input.required<boolean>();
  readonly email = input.required<string>();
  readonly error = input<string | null>(null);
  readonly confirmation = input<TicketTransferConfirmation | null>(null);
  readonly isTransferring = input.required<boolean>();
  readonly isBusy = input.required<boolean>();
  readonly pendingTransfer = input.required<PendingTicketTransfer | null>();
  readonly now = input.required<number>();
  readonly undoingTransferIds = input.required<ReadonlySet<string>>();

  readonly openRequested = output<void>();
  readonly closeRequested = output<void>();
  readonly emailChange = output<string>();
  readonly validateRequested = output<void>();
  readonly confirmRequested = output<void>();
  readonly clearConfirmationRequested = output<void>();
  readonly undoRequested = output<PendingTicketTransfer>();

  readonly hasError = computed(() => this.error() !== null);

  /** Derived from `TICKET_TRANSFER_UNDO_WINDOW_MS` so copy cannot drift. */
  readonly undoWindowMinutes = ticketTransferUndoWindowMinutes();

  readonly isConfirming = computed(
    () => this.confirmation()?.ticketId === this.ticket()._id,
  );

  readonly isUndoAvailable = computed(() => {
    const pending = this.pendingTransfer();
    return pending !== null && this.now() < pending.activateAt;
  });

  readonly isUndoing = computed(() => {
    const pending = this.pendingTransfer();
    return (
      pending !== null && this.undoingTransferIds().has(pending.transferId)
    );
  });

  readonly triggerId = computed(() => transferTriggerId(this.ticket()._id));
  readonly emailInputId = computed(() =>
    transferEmailInputId(this.ticket()._id),
  );
  readonly confirmButtonId = computed(() =>
    transferConfirmButtonId(this.ticket()._id),
  );
  readonly validateButtonId = computed(() =>
    transferValidateButtonId(this.ticket()._id),
  );
  readonly errorId = computed(
    () => `ticket-transfer-error-${safeTicketId(this.ticket()._id)}`,
  );

  formatDeadline(activateAt: number): string {
    return new Date(activateAt).toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    });
  }

  onEmailInput(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLInputElement) {
      this.emailChange.emit(target.value);
    }
  }

  onEmailEnter(event: Event): void {
    event.preventDefault();
    if (this.isConfirming()) return;
    this.validateRequested.emit();
  }
}
