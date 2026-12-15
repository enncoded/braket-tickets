import {CurrencyPipe, DatePipe} from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import {toast} from 'ngx-sonner';
import {AdminEventsService} from '@/features/admin/services/admin-events.service';
import {
  type EventManagementPurchase,
  type Guest,
  type ImportedTicketHolder,
} from '@/features/admin/models/event-management.model';
import {BraAlertDialogService} from '@ui/components/composites/alert-dialog/alert-dialog.service';
import {BraDialogService} from '@ui/components/composites/dialog/dialog.service';
import {
  ExportDialogComponent,
  type ExportDialogData,
} from '../export-dialog/export-dialog.component';
import {BraStatusBadgeComponent} from '@ui/components/primitives/status-badge/status-badge.component';
import {EmptyStateComponent} from '@ui/components/primitives/empty-state/empty-state.component';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardCardComponent} from '@ui/components/primitives/card/card.component';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {ZardTooltipDirective} from '@ui/components/primitives/tooltip/tooltip';
import {logger} from '@/utils/logger';
import {BrowserPlatformService} from '@/core/services/browser-platform.service';
import {formatEventDate} from '@/utils/event-date-format';
import {ADMIN_DATETIME} from '@/features/admin/utils/date-formats';

/**
 * An import batch grouped for display: its key, the source label (from the
 * first entry — one batch has one source), its entries, and the checked-in
 * count. Batch removal operates on the whole group.
 */
export interface ImportedBatchGroup {
  readonly batchKey: string;
  readonly sourceLabel: string;
  readonly entries: readonly ImportedTicketHolder[];
  readonly checkedInCount: number;
}

@Component({
  selector: 'app-event-management-purchases-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CurrencyPipe,
    DatePipe,
    BraStatusBadgeComponent,
    EmptyStateComponent,
    ZardButtonComponent,
    ZardCardComponent,
    ZardIconComponent,
    ZardTooltipDirective,
  ],
  templateUrl: './event-management-purchases-panel.component.html',
})
export class EventManagementPurchasesPanelComponent {
  private readonly adminEventsService = inject(AdminEventsService);
  private readonly dialogService = inject(BraDialogService);
  private readonly alertDialog = inject(BraAlertDialogService);
  private readonly browser = inject(BrowserPlatformService);

  /** Shared admin datetime format for both desktop and mobile timestamps. */
  protected readonly ADMIN_DATETIME = ADMIN_DATETIME;

  readonly eventTitle = input.required<string>();
  readonly eventDate = input.required<string>();
  readonly purchases = input.required<EventManagementPurchase[]>();
  readonly guests = input<Guest[]>([]);
  readonly importedEntries = input<ImportedTicketHolder[]>([]);
  readonly dataChanged = output<void>();

  /** Entry currently being removed (id) — disables its row affordances. */
  readonly removingEntryId = signal<string | null>(null);
  /** Batch currently being removed (batchKey) — disables the batch affordance. */
  readonly removingBatchKey = signal<string | null>(null);

  /**
   * Imported entries grouped by their import batch, in stable creation order.
   * Each batch renders together so the "remove batch" affordance and its
   * checked-in warning apply to a coherent set.
   */
  readonly importedBatches = computed<ImportedBatchGroup[]>(() => {
    const byBatch = new Map<string, ImportedTicketHolder[]>();
    for (const entry of this.importedEntries()) {
      const existing = byBatch.get(entry.batchKey);
      if (existing) {
        existing.push(entry);
      } else {
        byBatch.set(entry.batchKey, [entry]);
      }
    }
    return [...byBatch.entries()].map(([batchKey, entries]) => ({
      batchKey,
      sourceLabel: entries[0]?.sourceLabel ?? 'External',
      entries,
      checkedInCount: entries.filter((e) => e.checkedInAt !== undefined).length,
    }));
  });

  readonly hasImportedEntries = computed(
    () => this.importedEntries().length > 0,
  );

  importedEntryActionLabel(entry: ImportedTicketHolder): string {
    const name = entry.name || entry.email || 'ticket holder';
    const email = entry.email && entry.email !== name ? `, ${entry.email}` : '';
    const ref = entry.externalRef ? `, ${entry.externalRef}` : '';
    return `${name}${email}${ref}`;
  }

  async removeImportedEntry(entry: ImportedTicketHolder): Promise<void> {
    // Refuse while ANY removal (single or batch) is in flight so a single-entry
    // delete can't race a batch delete that also contains this entry.
    if (this.removingEntryId() || this.removingBatchKey()) return;
    this.removingEntryId.set(entry._id);
    try {
      await this.adminEventsService.removeImportedEntry(entry._id);
      toast.success('external ticket removed');
      this.dataChanged.emit();
    } catch (error) {
      logger.error('Failed to remove imported ticket entry', error);
      toast.error("couldn't remove that ticket");
    } finally {
      this.removingEntryId.set(null);
    }
  }

  removeImportedBatch(batch: ImportedBatchGroup): void {
    // Refuse while ANY removal is in flight (see removeImportedEntry).
    if (this.removingEntryId() || this.removingBatchKey()) return;

    const count = batch.entries.length;
    const ticketLabel = count === 1 ? 'ticket' : 'tickets';
    const checkedIn = batch.checkedInCount;
    // A batch with checked-in entries is removable, but warn — the door totals
    // drop accordingly and the audit entry records the checked-in count.
    const warning =
      checkedIn > 0
        ? ` heads up: ${checkedIn} of these ${checkedIn === 1 ? 'has' : 'have'} already checked in — removing drops them from the door count.`
        : '';

    this.alertDialog.confirm({
      zTitle: 'remove import batch',
      zDescription: `remove all ${count} external ${ticketLabel} from the "${batch.sourceLabel}" import?${warning} this can't be undone.`,
      zOkText: 'remove batch',
      zCancelText: 'keep them',
      zOkDestructive: true,
      zMaskClosable: false,
      zOnOk: () => {
        void this.performBatchRemoval(batch);
      },
    });
  }

  private async performBatchRemoval(batch: ImportedBatchGroup): Promise<void> {
    // A single-entry removal may have started while the confirm dialog was open.
    if (this.removingEntryId() || this.removingBatchKey()) return;
    this.removingBatchKey.set(batch.batchKey);
    try {
      const result = await this.adminEventsService.removeImportedBatch(
        // The batch's entries all share one event; the panel is event-scoped.
        batch.entries[0]?.eventId ?? '',
        batch.batchKey,
      );
      toast.success(
        `removed ${result.removedCount} external ${result.removedCount === 1 ? 'ticket' : 'tickets'}`,
      );
      this.dataChanged.emit();
    } catch (error) {
      logger.error('Failed to remove imported ticket batch', error);
      toast.error("couldn't remove that batch");
    } finally {
      this.removingBatchKey.set(null);
    }
  }

  readonly isGeneratingPdf = signal<string | null>(null);
  readonly expandedPurchaseIds = signal<Set<EventManagementPurchase['id']>>(
    new Set(),
  );

  openExportDialog(): void {
    const dialogData: ExportDialogData = {
      purchases: this.purchases(),
      guests: this.guests(),
      importedEntries: this.importedEntries(),
      eventTitle: this.eventTitle(),
      eventDate: formatEventDate(this.eventDate(), 'fullDate') ?? undefined,
    };

    this.dialogService.create({
      zTitle: 'Export Attendee List',
      zDescription: `Export ${this.purchases().length + this.guests().length + this.importedEntries().length} attendees to CSV or PDF`,
      zContent: ExportDialogComponent,
      zData: dialogData,
      zHideFooter: true,
      zWidth: '420px',
    });
  }

  isPurchaseExpanded(purchaseId: EventManagementPurchase['id']): boolean {
    return this.expandedPurchaseIds().has(purchaseId);
  }

  togglePurchaseTickets(purchaseId: EventManagementPurchase['id']): void {
    this.expandedPurchaseIds.update((current) => {
      const next = new Set(current);
      if (next.has(purchaseId)) {
        next.delete(purchaseId);
      } else {
        next.add(purchaseId);
      }
      return next;
    });
  }

  canViewTicket(purchase: EventManagementPurchase): boolean {
    return Boolean(purchase.id);
  }

  async viewTicket(purchase: EventManagementPurchase): Promise<void> {
    if (this.isGeneratingPdf()) return;

    this.isGeneratingPdf.set(purchase.id);
    try {
      const pdfDataUrl = await this.adminEventsService.getTicketPdf(
        purchase.id,
      );
      if (!this.browser.openPdfPreview(pdfDataUrl, 'Ticket PDF')) {
        logger.error('Popup blocked');
        toast.error('popup blocked — allow popups to view the ticket');
      } else {
        toast.success('ticket pdf opened');
      }
    } catch (error) {
      logger.error('Failed to generate ticket PDF', error);
      toast.error('failed to generate ticket pdf');
    } finally {
      this.isGeneratingPdf.set(null);
    }
  }

  buyerActionLabel(purchase: EventManagementPurchase): string {
    const name = purchase.userName || purchase.userEmail || 'buyer';
    const email =
      purchase.userEmail && purchase.userEmail !== name
        ? `, ${purchase.userEmail}`
        : '';
    return `${name}${email}, order ${this.idSuffix(purchase.id)}`;
  }

  private idSuffix(id: string): string {
    return (id.length <= 8 ? id : id.slice(-6)).toUpperCase();
  }
}
