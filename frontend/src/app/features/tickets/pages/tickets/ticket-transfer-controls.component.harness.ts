import {ComponentHarness, TestKey} from '@angular/cdk/testing';

/** Harness for the ticket transfer controls inside a ticket card. */
export class TicketTransferControlsHarness extends ComponentHarness {
  static hostSelector = 'app-ticket-transfer-controls';

  async hasOpenButton(): Promise<boolean> {
    return (
      (await this.locatorForOptional(
        '[data-testid="ticket-transfer-open"]',
      )()) !== null
    );
  }

  async isOpenButtonDisabled(): Promise<boolean> {
    const button = await this.locatorFor(
      '[data-testid="ticket-transfer-open"]',
    )();
    return (await button.getAttribute('disabled')) !== null;
  }

  async clickOpenButton(): Promise<void> {
    const button = await this.locatorFor(
      '[data-testid="ticket-transfer-open"]',
    )();
    await button.click();
  }

  async hasPanel(): Promise<boolean> {
    return (
      (await this.locatorForOptional('[data-testid="transfer-panel"]')()) !==
      null
    );
  }

  async enterEmail(email: string): Promise<void> {
    const input = await this.locatorFor(
      '[data-testid="transfer-email-input"]',
    )();
    await input.clear();
    await input.sendKeys(email);
  }

  async pressEnterInEmail(): Promise<void> {
    const input = await this.locatorFor(
      '[data-testid="transfer-email-input"]',
    )();
    await input.sendKeys(TestKey.ENTER);
  }

  async getEmailInputValue(): Promise<string> {
    const input = await this.locatorFor(
      '[data-testid="transfer-email-input"]',
    )();
    return input.getProperty<string>('value');
  }

  async hasValidateButton(): Promise<boolean> {
    return (
      (await this.locatorForOptional(
        '[data-testid="transfer-validate-button"]',
      )()) !== null
    );
  }

  async clickValidate(): Promise<void> {
    const button = await this.locatorFor(
      '[data-testid="transfer-validate-button"]',
    )();
    await button.click();
  }

  async getErrorText(): Promise<string | null> {
    const error = await this.locatorForOptional(
      '[data-testid="transfer-error"]',
    )();
    return error ? (await error.text()).trim() : null;
  }

  async clickCancelFlow(): Promise<void> {
    const button = await this.locatorFor(
      '[data-testid="transfer-cancel-flow"]',
    )();
    await button.click();
  }

  async isOpenButtonFocused(): Promise<boolean> {
    const button = await this.locatorFor(
      '[data-testid="ticket-transfer-open"]',
    )();
    return button.isFocused();
  }

  async isEmailInputFocused(): Promise<boolean> {
    const input = await this.locatorFor(
      '[data-testid="transfer-email-input"]',
    )();
    return input.isFocused();
  }

  async isValidateButtonFocused(): Promise<boolean> {
    const button = await this.locatorFor(
      '[data-testid="transfer-validate-button"]',
    )();
    return button.isFocused();
  }
}
