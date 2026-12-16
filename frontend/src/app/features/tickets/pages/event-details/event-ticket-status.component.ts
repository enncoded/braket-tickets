import {ChangeDetectionStrategy, Component, input} from '@angular/core';

import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';

export type EventTicketSalesStatus = 'active' | 'paused' | 'ended' | null;

@Component({
  selector: 'app-event-ticket-status',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ZardIconComponent],
  host: {
    class: 'block',
  },
  template: `
    @if (isSoldOut()) {
      <div data-testid="sold-out-banner" class="sold-out-status-stack">
        <div
          role="status"
          aria-live="polite"
          class="rounded border border-destructive/25 bg-destructive/10 px-4 py-4 text-destructive-text"
        >
          <div class="flex items-start gap-3">
            <z-icon zType="circle-alert" class="mt-0.5 h-4 w-4 shrink-0" />
            <div class="min-w-0 flex-1">
              <p class="font-mono text-xs tracking-widest uppercase">
                Sold Out
              </p>
              <p class="mt-1 text-sm leading-relaxed text-foreground/75">
                No tickets are available right now.
              </p>
            </div>
          </div>
        </div>
      </div>
    } @else if (ticketSalesStatus() === 'paused') {
      <div
        class="rounded border border-warning/40 bg-warning/10 px-4 py-3"
        data-testid="paused-sales-banner"
      >
        <div
          class="flex items-center gap-2 font-mono text-xs tracking-wider text-foreground uppercase dark:text-warning"
        >
          <z-icon zType="clock" />
          Ticket Sales Are Paused
        </div>
        <p class="mt-1 text-xs text-muted-foreground">
          Sales temporarily paused by the organizer
        </p>
      </div>
    } @else if (ticketSalesStatus() === 'ended') {
      <div
        class="flex items-center gap-2 rounded border border-destructive/20 bg-destructive/10 px-4 py-3 font-mono text-xs tracking-wider text-destructive-text uppercase"
      >
        <z-icon zType="circle-alert" />
        Ticket Sales Have Ended
      </div>
    }
  `,
  styles: `
    .sold-out-status-stack {
      display: grid;
      gap: 12px;
    }
  `,
})
export class EventTicketStatusComponent {
  readonly ticketSalesStatus = input.required<EventTicketSalesStatus>();
  readonly isSoldOut = input.required<boolean>();
}
