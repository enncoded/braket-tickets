import {ComponentHarness, TestKey} from '@angular/cdk/testing';
import {waitForHarnessCondition} from '@/testing/harness-wait';
import {TicketTransferControlsHarness} from './ticket-transfer-controls.component.harness';

/** Sub-harness for individual ticket cards */
class TicketCardHarness extends ComponentHarness {
  static hostSelector = 'z-card';

  async getStatusBadgeText(): Promise<string | null> {
    const badge = await this.locatorForOptional(
      '[data-testid="ticket-status-badge"]',
    )();
    if (!badge) return null;
    return (await badge.text()).trim();
  }

  async getTierText(): Promise<string | null> {
    const tierEl = await this.locatorForOptional(
      '[data-testid="ticket-tier"]',
    )();
    if (!tierEl) return null;
    return (await tierEl.text()).trim();
  }

  async hasListForResaleButton(): Promise<boolean> {
    const button = await this.locatorForOptional(
      'button[aria-label="List this ticket for resale"]',
    )();
    return button !== null;
  }

  async clickListForResale(): Promise<void> {
    const button = await this.locatorFor(
      'button[aria-label="List this ticket for resale"]',
    )();
    await button.click();
  }

  async isListForResaleDisabled(): Promise<boolean> {
    const button = await this.locatorFor(
      'button[aria-label="List this ticket for resale"]',
    )();
    return (await button.getAttribute('disabled')) !== null;
  }

  async hasResaleConfirmationPanel(): Promise<boolean> {
    const panel = await this.locatorForOptional(
      '[data-testid="resale-confirmation-panel"]',
    )();
    return panel !== null;
  }

  async getResaleSellerDisclosureText(): Promise<string | null> {
    const panel = await this.locatorForOptional(
      '[data-testid="resale-seller-disclosure"]',
    )();
    return panel ? (await panel.text()).trim() : null;
  }

  async getResaleSellerDisclosureUnavailableText(): Promise<string | null> {
    const panel = await this.locatorForOptional(
      '[data-testid="resale-seller-disclosure-unavailable"]',
    )();
    return panel ? (await panel.text()).trim() : null;
  }

  async getResaleSellerDisclosureNoteText(): Promise<string | null> {
    const note = await this.locatorForOptional(
      '[data-testid="resale-seller-disclosure-note"]',
    )();
    return note ? (await note.text()).trim() : null;
  }

  async isConfirmResaleListingDisabled(): Promise<boolean> {
    const button = await this.locatorFor(
      '[data-testid="ticket-confirm-resale"]',
    )();
    return (await button.getAttribute('disabled')) !== null;
  }

  async isConfirmResaleListingFocused(): Promise<boolean> {
    const button = await this.locatorFor(
      '[data-testid="ticket-confirm-resale"]',
    )();
    return button.isFocused();
  }

  async waitForConfirmResaleListingFocus(): Promise<void> {
    await waitForHarnessCondition(
      async () => this.isConfirmResaleListingFocused(),
      {
        description: 'confirm resale listing focus',
      },
    );
  }

  async clickConfirmResaleListing(): Promise<void> {
    const button = await this.locatorFor(
      '[data-testid="ticket-confirm-resale"]',
    )();
    await button.click();
  }

  async clickCancelResaleFlow(): Promise<void> {
    const button = await this.locatorFor(
      '[data-testid="ticket-cancel-resale-flow"]',
    )();
    await button.click();
  }

  async hasCancelListingButton(): Promise<boolean> {
    const button = await this.locatorForOptional(
      'button[aria-label="Cancel resale listing"]',
    )();
    return button !== null;
  }

  async clickCancelListing(): Promise<void> {
    const button = await this.locatorFor(
      'button[aria-label="Cancel resale listing"]',
    )();
    await button.click();
  }

  async hasQueuedBanner(): Promise<boolean> {
    const banner = await this.locatorForOptional(
      '[data-testid="queued-banner"]',
    )();
    return banner !== null;
  }

  async hasAvailableBanner(): Promise<boolean> {
    const banner = await this.locatorForOptional(
      '[data-testid="available-banner"]',
    )();
    return banner !== null;
  }

  async hasPendingBanner(): Promise<boolean> {
    const banner = await this.locatorForOptional('.border-accent/20')();
    return banner !== null;
  }

  async getEventTitle(): Promise<string | null> {
    const el = await this.locatorForOptional(
      '[data-testid="ticket-event-title"]',
    )();
    if (!el) return null;
    return (await el.text()).trim();
  }

  /** Returns true if the QR code image is present and has a loaded src (data URL). */
  async hasQrRendered(): Promise<boolean> {
    const img = await this.locatorForOptional('app-qr img')();
    if (!img) return false;
    const src = await img.getAttribute('src');
    return src !== null && src.length > 0;
  }

  /** The QR image's src (a PNG data URL) for decoding in an E2E spec. */
  async getQrImageSrc(): Promise<string | null> {
    const img = await this.locatorForOptional('app-qr img')();
    if (!img) return null;
    return img.getAttribute('src');
  }

  async hasDownloadPdfButton(): Promise<boolean> {
    const btn = await this.locatorForOptional(
      '[data-testid="ticket-download-pdf"]',
    )();
    return btn !== null;
  }

  async clickDownloadPdf(): Promise<void> {
    const btn = await this.locatorFor('[data-testid="ticket-download-pdf"]')();
    await btn.click();
  }

  private _transferControls = this.locatorForOptional(
    TicketTransferControlsHarness,
  );

  async getTransferControls(): Promise<TicketTransferControlsHarness | null> {
    return this._transferControls();
  }

  async hasTransferButton(): Promise<boolean> {
    const controls = await this.getTransferControls();
    return controls ? controls.hasOpenButton() : false;
  }

  async clickTransferButton(): Promise<void> {
    const controls = await this.getTransferControls();
    if (!controls) throw new Error('Transfer controls not found');
    await controls.clickOpenButton();
  }

  async hasTransferPanel(): Promise<boolean> {
    const controls = await this.getTransferControls();
    return controls ? controls.hasPanel() : false;
  }

  async enterTransferEmail(email: string): Promise<void> {
    const controls = await this.getTransferControls();
    if (!controls) throw new Error('Transfer controls not found');
    await controls.enterEmail(email);
  }

  async getTransferEmailText(): Promise<string | null> {
    const controls = await this.getTransferControls();
    return controls ? controls.getEmailInputValue() : null;
  }

  async clickValidateTransferRecipient(): Promise<void> {
    const controls = await this.getTransferControls();
    if (!controls) throw new Error('Transfer controls not found');
    await controls.clickValidate();
  }

  async getTransferErrorText(): Promise<string | null> {
    const controls = await this.getTransferControls();
    return controls ? controls.getErrorText() : null;
  }

  async clickCancelTransferFlow(): Promise<void> {
    const controls = await this.getTransferControls();
    if (!controls) throw new Error('Transfer controls not found');
    await controls.clickCancelFlow();
  }

  async isTransferTriggerFocused(): Promise<boolean> {
    const controls = await this.getTransferControls();
    return controls ? controls.isOpenButtonFocused() : false;
  }

  async isTransferEmailInputFocused(): Promise<boolean> {
    const controls = await this.getTransferControls();
    return controls ? controls.isEmailInputFocused() : false;
  }

  async isTransferValidateButtonFocused(): Promise<boolean> {
    const controls = await this.getTransferControls();
    return controls ? controls.isValidateButtonFocused() : false;
  }
}

export class ZardTicketsHarness extends ComponentHarness {
  static hostSelector = 'app-tickets';

  private _ticketCards = this.locatorForAll(TicketCardHarness);
  private _emptyState = this.locatorForOptional('app-empty-state');
  private _errorState = this.locatorForOptional(
    '[data-testid="tickets-error-state"]',
  );
  private _header = this.locatorForOptional('h1');
  private _footer = this.locatorForOptional('app-footer');

  async getTicketCount(): Promise<number> {
    return (await this._ticketCards()).length;
  }

  async hasEmptyState(): Promise<boolean> {
    const empty = await this._emptyState();
    return empty !== null;
  }

  async hasLoadingSkeletons(): Promise<boolean> {
    const skeleton = await this.locatorForOptional('z-skeleton')();
    return skeleton !== null;
  }

  async hasErrorState(): Promise<boolean> {
    const error = await this._errorState();
    return error !== null;
  }

  async hasHeader(): Promise<boolean> {
    return (await this._header()) !== null;
  }

  async hasFooter(): Promise<boolean> {
    return (await this._footer()) !== null;
  }

  async getTicketCard(index: number): Promise<TicketCardHarness> {
    const cards = await this._ticketCards();
    if (index >= cards.length)
      throw new Error(
        `Ticket index ${index} out of range (${cards.length} cards)`,
      );
    return cards[index];
  }

  async getTicketCards(): Promise<TicketCardHarness[]> {
    return this._ticketCards();
  }

  /** Find a ticket card whose event title contains the given string (case-insensitive). */
  async getTicketCardByEventTitle(
    title: string,
  ): Promise<TicketCardHarness | null> {
    const cards = await this._ticketCards();
    for (const card of cards) {
      const cardTitle = await card.getEventTitle();
      if (
        cardTitle !== null &&
        cardTitle.toLowerCase().includes(title.toLowerCase())
      ) {
        return card;
      }
    }
    return null;
  }

  private _transferDialog = this.locatorForOptional(
    '[data-testid="transfer-confirmation-dialog"]',
  );
  private _transferSuccess = this.locatorForOptional(
    '[data-testid="transfer-success"]',
  );

  async hasTransferConfirmationDialog(): Promise<boolean> {
    return (await this._transferDialog()) !== null;
  }

  async getTransferConfirmationText(): Promise<string | null> {
    const dialog = await this._transferDialog();
    return dialog ? (await dialog.text()).trim() : null;
  }

  async isTransferDialogLabelled(): Promise<boolean> {
    const dialog = await this._transferDialog();
    if (!dialog) return false;
    const role = await dialog.getAttribute('role');
    const labelledBy = await dialog.getAttribute('aria-labelledby');
    const describedBy = await dialog.getAttribute('aria-describedby');
    return (
      role === 'dialog' &&
      labelledBy !== null &&
      describedBy !== null &&
      (await this.locatorForOptional(`#${labelledBy}`)()) !== null
    );
  }

  async isTransferDialogModal(): Promise<boolean> {
    const dialog = await this._transferDialog();
    return dialog ? (await dialog.getAttribute('aria-modal')) === 'true' : false;
  }

  async hasTransferDialogFocusTrap(): Promise<boolean> {
    const dialog = await this._transferDialog();
    return (
      dialog !== null &&
      (await dialog.getAttribute('cdktrapfocus')) !== null
    );
  }

  async clickConfirmTransferDialog(): Promise<void> {
    const button = await this.locatorFor(
      '[data-testid="transfer-dialog-confirm"]',
    )();
    await button.click();
  }

  async clickCancelTransferDialog(): Promise<void> {
    const button = await this.locatorFor(
      '[data-testid="transfer-dialog-cancel"]',
    )();
    await button.click();
  }

  async isTransferDialogConfirmDisabled(): Promise<boolean> {
    const button = await this.locatorFor(
      '[data-testid="transfer-dialog-confirm"]',
    )();
    return (await button.getAttribute('disabled')) !== null;
  }

  async isTransferDialogCancelFocused(): Promise<boolean> {
    const button = await this.locatorForOptional(
      '[data-testid="transfer-dialog-cancel"]',
    )();
    return (await button?.isFocused()) ?? false;
  }

  async isTransferDialogConfirmFocused(): Promise<boolean> {
    const button = await this.locatorForOptional(
      '[data-testid="transfer-dialog-confirm"]',
    )();
    return (await button?.isFocused()) ?? false;
  }

  async pressEscapeOnTransferDialog(): Promise<void> {
    const dialog = await this._transferDialog();
    if (!dialog) throw new Error('Transfer confirmation dialog is not open');
    await dialog.sendKeys(TestKey.ESCAPE);
  }

  async hasTransferSuccess(): Promise<boolean> {
    return (await this._transferSuccess()) !== null;
  }

  async getTransferSuccessText(): Promise<string | null> {
    const success = await this._transferSuccess();
    return success ? (await success.text()).trim() : null;
  }

  async clickDismissTransferSuccess(): Promise<void> {
    const button = await this.locatorFor(
      '[aria-label="Dismiss transfer confirmation"]',
    )();
    await button.click();
  }
}
