import {test, expect, uniqueName} from './helpers/test-setup';
import {getHarnessWhenVisible} from './helpers/harness-helpers';
import {signInUser} from './test-utils/auth-helpers';
import {api} from '@convex/_generated/api';
import type {Id} from '@convex/_generated/dataModel';
import {ZardTicketsHarness} from '../src/app/features/tickets/pages/tickets/tickets.component.harness';

/**
 * E2E tests for holder-to-holder ticket transfer.
 *
 * The flow exercises the real UI: open the transfer panel, check the recipient,
 * confirm, send, watch the undo banner, and undo. Backend seeding only sets up
 * the sender, the recipient and the ticket.
 */
test.describe('Ticket Transfer', () => {
  test.slow();

  test('sender can start a transfer and undo it from the ticket card', async ({
    page,
    convexHelper,
  }) => {
    const senderEmail = `transfer-sender-${Date.now()}@test.com`;
    const sender = await convexHelper.action(
      api.testing.users_node.seedUserAndGetTokens,
      {
        email: senderEmail,
        password: 'SenderPass123!',
        name: 'Transfer Sender',
      },
    );

    const recipientEmail = `transfer-recipient-${Date.now()}@test.com`;
    await convexHelper.action(api.testing.users_node.seedUserAndGetTokens, {
      email: recipientEmail,
      password: 'RecipientPass123!',
      name: 'Transfer Recipient',
    });

    const eventTitle = uniqueName('Transfer Event');
    const organizerId = await convexHelper.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: uniqueName('Transfer Org'),
        isPlatformOrganizer: true,
      },
    );
    const eventId = await convexHelper.mutation(api.testing.events.seedEvent, {
      title: eventTitle,
      date: new Date(2030, 8, 1).toISOString(),
      price: 2500,
      totalTickets: 10,
      status: 'published',
      visibility: 'public',
      organizerId,
      maxTicketsPerUser: 4,
    });

    await convexHelper.mutation(api.testing.tickets.seedTicket, {
      userId: sender.userId as Id<'users'>,
      eventId: eventId as Id<'events'>,
      status: 'valid',
      tier: 'regular',
      trustSource: 'open_access',
    });

    await signInUser(page, senderEmail, 'SenderPass123!');

    await page.goto('/tickets');
    const ticketsHarness = await getHarnessWhenVisible(
      page,
      ZardTicketsHarness,
    );
    await expect
      .poll(() => ticketsHarness.getTicketCardByEventTitle(eventTitle), {
        timeout: 30000,
        message: `Ticket card for "${eventTitle}" not found`,
      })
      .toBeTruthy();

    const card = (await ticketsHarness.getTicketCardByEventTitle(eventTitle))!;

    await expect
      .poll(() => card.hasTransferButton(), {timeout: 10000})
      .toBe(true);
    await card.clickTransferButton();
    await expect
      .poll(() => card.hasTransferPanel(), {timeout: 10000})
      .toBe(true);

    await card.enterTransferEmail(recipientEmail);
    await card.clickValidateTransferRecipient();

    await expect
      .poll(() => card.hasTransferConfirmationPanel(), {timeout: 10000})
      .toBe(true);
    await expect
      .poll(() => card.getTransferConfirmationText(), {timeout: 10000})
      .toContain(recipientEmail);
    await expect
      .poll(() => card.getTransferConfirmationText(), {timeout: 10000})
      .not.toContain('Transfer Recipient');

    await card.clickConfirmTransfer();

    await expect
      .poll(() => card.hasPendingTransferBanner(), {timeout: 15000})
      .toBe(true);
    await expect
      .poll(() => card.getPendingTransferBannerText(), {timeout: 10000})
      .toContain(recipientEmail);
    await expect
      .poll(() => card.getPendingTransferBannerText(), {timeout: 10000})
      .toContain('Undo available until');
    await expect
      .poll(() => card.hasUndoTransferButton(), {timeout: 10000})
      .toBe(true);
    await expect
      .poll(() => card.hasTransferButton(), {timeout: 10000})
      .toBe(false);

    await card.clickUndoTransfer();

    await expect
      .poll(() => card.hasPendingTransferBanner(), {timeout: 15000})
      .toBe(false);
    await expect
      .poll(() => card.hasTransferButton(), {timeout: 10000})
      .toBe(true);
  });
});
