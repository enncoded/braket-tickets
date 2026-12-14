import fs from 'fs';
import path from 'path';

import type {Page} from '@playwright/test';

import {test, expect, uniqueName} from './helpers/test-setup';
import type {ConvexHelper} from './helpers/test-setup';
import {getHarnessWhenVisible} from './helpers/harness-helpers';
import {EmailHarness} from './helpers/email-harness';
import {signInUser} from './test-utils/auth-helpers';
import {api} from '@convex/_generated/api';
import type {Id} from '@convex/_generated/dataModel';
import {ZardTicketsHarness} from '../src/app/features/tickets/pages/tickets/tickets.component.harness';
import {CheckInComponentHarness} from '../src/app/features/admin/pages/check-in/check-in.component.harness';
import {CheckInScannerComponentHarness} from '../src/app/features/admin/components/check-in-scanner/check-in-scanner.component.harness';

/**
 * E2E tests for holder-to-holder ticket transfer.
 *
 * The flow exercises the real UI: open the transfer panel, check the recipient,
 * confirm in the modal, and the ticket moves immediately. Backend seeding only
 * sets up the users, the event and the ticket.
 */
test.describe('Ticket Transfer', () => {
  test.slow();

  test('scenario 1: sender confirms, loses the ticket, and the recipient gets it', async ({
    page,
    convexHelper,
  }) => {
    const fixture = await seedTransferFixture(convexHelper, {
      resaleEnabled: true,
    });

    await signInUser(page, fixture.senderEmail, fixture.senderPassword);
    await page.goto('/tickets');
    const ticketsHarness = await getHarnessWhenVisible(
      page,
      ZardTicketsHarness,
    );
    const card = await waitForTicketCard(ticketsHarness, fixture.eventTitle);

    await expect
      .poll(() => card.hasListForResaleButton(), {timeout: 10000})
      .toBe(true);
    await expect
      .poll(() => card.hasTransferButton(), {timeout: 10000})
      .toBe(true);

    await card.clickTransferButton();
    await expect
      .poll(() => card.hasTransferPanel(), {timeout: 10000})
      .toBe(true);

    await card.enterTransferEmail(fixture.recipientEmail);
    await card.clickValidateTransferRecipient();

    await expect
      .poll(() => ticketsHarness.hasTransferConfirmationDialog(), {
        timeout: 10000,
      })
      .toBe(true);
    await expect
      .poll(() => ticketsHarness.getTransferConfirmationText(), {
        timeout: 10000,
      })
      .toContain(fixture.recipientEmail);
    await expect
      .poll(() => ticketsHarness.getTransferConfirmationText(), {
        timeout: 10000,
      })
      .toContain('You cannot undo this!');

    await ticketsHarness.clickConfirmTransferDialog();

    await expect
      .poll(() => ticketsHarness.hasTransferSuccess(), {timeout: 15000})
      .toBe(true);
    await expect
      .poll(() => ticketsHarness.getTransferSuccessText(), {timeout: 10000})
      .toContain(`Ticket sent to ${fixture.recipientEmail}`);

    // The sender no longer holds it.
    await expect
      .poll(
        async () => {
          if (await ticketsHarness.hasLoadingSkeletons()) return 'loading';
          if (
            await ticketsHarness.getTicketCardByEventTitle(fixture.eventTitle)
          ) {
            return 'card';
          }
          return (await ticketsHarness.hasEmptyState()) ? 'empty' : 'loading';
        },
        {timeout: 30000},
      )
      .toBe('empty');

    // The recipient holds it and can hand it on, but cannot resell it.
    await signInUser(page, fixture.recipientEmail, fixture.recipientPassword);
    await page.goto('/tickets');
    const recipientTickets = await getHarnessWhenVisible(
      page,
      ZardTicketsHarness,
    );
    const recipientCard = await waitForTicketCard(
      recipientTickets,
      fixture.eventTitle,
    );
    await expect
      .poll(() => recipientCard.hasQrRendered(), {timeout: 10000})
      .toBe(true);
    await expect
      .poll(() => recipientCard.hasTransferButton(), {timeout: 10000})
      .toBe(true);
    await expect
      .poll(() => recipientCard.hasListForResaleButton(), {timeout: 10000})
      .toBe(false);
  });

  test('scenario 2: cancel leaves the ticket and the panel untouched', async ({
    page,
    convexHelper,
  }) => {
    const fixture = await seedTransferFixture(convexHelper, {
      resaleEnabled: true,
    });

    await signInUser(page, fixture.senderEmail, fixture.senderPassword);
    await page.goto('/tickets');
    const ticketsHarness = await getHarnessWhenVisible(
      page,
      ZardTicketsHarness,
    );
    const card = await waitForTicketCard(ticketsHarness, fixture.eventTitle);

    await card.clickTransferButton();
    await expect
      .poll(() => card.hasTransferPanel(), {timeout: 10000})
      .toBe(true);
    await card.enterTransferEmail(fixture.recipientEmail);
    await card.clickValidateTransferRecipient();
    await expect
      .poll(() => ticketsHarness.hasTransferConfirmationDialog(), {
        timeout: 10000,
      })
      .toBe(true);

    await ticketsHarness.clickCancelTransferDialog();

    await expect
      .poll(() => ticketsHarness.hasTransferConfirmationDialog(), {
        timeout: 10000,
      })
      .toBe(false);
    await expect
      .poll(() => ticketsHarness.hasTransferSuccess(), {timeout: 10000})
      .toBe(false);
    await expect
      .poll(() => card.hasTransferPanel(), {timeout: 10000})
      .toBe(true);
    await expect
      .poll(() => card.getTransferEmailText(), {timeout: 10000})
      .toBe(fixture.recipientEmail);

    await card.clickCancelTransferFlow();
    await expect
      .poll(() => card.hasTransferPanel(), {timeout: 10000})
      .toBe(false);
    await expect
      .poll(() => card.hasTransferButton(), {timeout: 10000})
      .toBe(true);
    await expect
      .poll(() => card.hasListForResaleButton(), {timeout: 10000})
      .toBe(true);

    // The recipient still has nothing.
    await signInUser(page, fixture.recipientEmail, fixture.recipientPassword);
    await page.goto('/tickets');
    const recipientTickets = await getHarnessWhenVisible(
      page,
      ZardTicketsHarness,
    );
    await expect
      .poll(
        async () => {
          if (await recipientTickets.hasLoadingSkeletons()) return 'loading';
          if (
            await recipientTickets.getTicketCardByEventTitle(
              fixture.eventTitle,
            )
          ) {
            return 'card';
          }
          return (await recipientTickets.hasEmptyState()) ? 'empty' : 'loading';
        },
        {timeout: 30000},
      )
      .toBe('empty');
  });

  test('scenario 3: confirmation rotates the QR token and the door rejects the old one', async ({
    page,
    adminPage,
    convexHelper,
  }) => {
    const fixture = await seedTransferFixture(convexHelper);

    await signInUser(page, fixture.senderEmail, fixture.senderPassword);
    await page.goto('/tickets');
    const senderTickets = await getHarnessWhenVisible(page, ZardTicketsHarness);
    const senderCard = await waitForTicketCard(
      senderTickets,
      fixture.eventTitle,
    );

    const tokenBefore = await getTicketScanToken(
      convexHelper,
      fixture.ticketId,
    );
    await expect
      .poll(() => senderCard.hasQrRendered(), {timeout: 10000})
      .toBe(true);
    const payloadBefore = await decodeQrImage(
      page,
      await senderCard.getQrImageSrc(),
    );
    expect(payloadBefore).toBe(`TICKET:${tokenBefore}`);

    await confirmTransfer(senderTickets, senderCard, fixture.recipientEmail);
    await expect
      .poll(() => senderTickets.hasTransferSuccess(), {timeout: 15000})
      .toBe(true);

    // The recipient's card renders the rotated token.
    await signInUser(page, fixture.recipientEmail, fixture.recipientPassword);
    await page.goto('/tickets');
    const recipientTickets = await getHarnessWhenVisible(
      page,
      ZardTicketsHarness,
    );
    const recipientCard = await waitForTicketCard(
      recipientTickets,
      fixture.eventTitle,
    );
    await expect
      .poll(() => recipientCard.hasQrRendered(), {timeout: 10000})
      .toBe(true);
    const tokenAfter = await getTicketScanToken(convexHelper, fixture.ticketId);
    const payloadAfter = await decodeQrImage(
      page,
      await recipientCard.getQrImageSrc(),
    );
    expect(payloadAfter).toBe(`TICKET:${tokenAfter}`);
    expect(tokenAfter).not.toBe(tokenBefore);
    expect(payloadAfter).not.toBe(payloadBefore);

    await adminPage.goto('/scanner');
    await expect(
      adminPage.getByRole('heading', {name: 'Check-In'}),
    ).toBeVisible();
    const checkIn = await getHarnessWhenVisible(
      adminPage,
      CheckInComponentHarness,
      15000,
      'attached',
    );
    await checkIn.selectEventByLabel(fixture.eventTitle);
    const scanner = await getHarnessWhenVisible(
      adminPage,
      CheckInScannerComponentHarness,
      15000,
      'attached',
    );

    // The old token is dead at the door; the new one checks the ticket in.
    await feedScanner(adminPage, payloadBefore);
    await expect
      .poll(() => scanner.getResultMessage(), {timeout: 15000})
      .toContain('Invalid Ticket QR Code');

    await feedScanner(adminPage, payloadAfter);
    await expect
      .poll(() => scanner.getResultMessage(), {timeout: 15000})
      .toContain('Successfully checked in');
  });

  test('scenario 4: the recipient can transfer onward but has no resale', async ({
    page,
    convexHelper,
  }) => {
    const fixture = await seedTransferFixture(convexHelper, {
      resaleEnabled: true,
    });
    const onwardEmail = `transfer-onward-${Date.now()}@test.com`;
    const onwardPassword = 'OnwardPass123!';
    const onwardName = `Transfer Onward ${Date.now()}`;
    await convexHelper.action(api.testing.users_node.seedUserAndGetTokens, {
      email: onwardEmail,
      password: onwardPassword,
      name: onwardName,
    });

    await signInUser(page, fixture.senderEmail, fixture.senderPassword);
    await page.goto('/tickets');
    const senderTickets = await getHarnessWhenVisible(page, ZardTicketsHarness);
    const senderCard = await waitForTicketCard(
      senderTickets,
      fixture.eventTitle,
    );
    await confirmTransfer(senderTickets, senderCard, fixture.recipientEmail);

    // The first recipient holds it, can hand it on, and cannot resell it.
    await signInUser(page, fixture.recipientEmail, fixture.recipientPassword);
    await page.goto('/tickets');
    const firstRecipientTickets = await getHarnessWhenVisible(
      page,
      ZardTicketsHarness,
    );
    const firstRecipientCard = await waitForTicketCard(
      firstRecipientTickets,
      fixture.eventTitle,
    );
    await expect
      .poll(() => firstRecipientCard.hasTransferButton(), {timeout: 10000})
      .toBe(true);
    await expect
      .poll(() => firstRecipientCard.hasListForResaleButton(), {
        timeout: 10000,
      })
      .toBe(false);

    await confirmTransfer(
      firstRecipientTickets,
      firstRecipientCard,
      onwardEmail,
    );
    await expect
      .poll(
        async () => {
          if (await firstRecipientTickets.hasLoadingSkeletons())
            return 'loading';
          if (
            await firstRecipientTickets.getTicketCardByEventTitle(
              fixture.eventTitle,
            )
          ) {
            return 'card';
          }
          return (await firstRecipientTickets.hasEmptyState())
            ? 'empty'
            : 'loading';
        },
        {timeout: 30000},
      )
      .toBe('empty');

    await signInUser(page, onwardEmail, onwardPassword);
    await page.goto('/tickets');
    const onwardTickets = await getHarnessWhenVisible(
      page,
      ZardTicketsHarness,
    );
    const onwardCard = await waitForTicketCard(
      onwardTickets,
      fixture.eventTitle,
    );
    await expect
      .poll(() => onwardCard.hasTransferButton(), {timeout: 10000})
      .toBe(true);
    await expect
      .poll(() => onwardCard.hasListForResaleButton(), {timeout: 10000})
      .toBe(false);
  });

  test('scenario 5: sender completion email and recipient ticket email', async ({
    page,
    convexHelper,
  }) => {
    const fixture = await seedTransferFixture(convexHelper);

    await signInUser(page, fixture.senderEmail, fixture.senderPassword);
    await page.goto('/tickets');
    const ticketsHarness = await getHarnessWhenVisible(
      page,
      ZardTicketsHarness,
    );
    const card = await waitForTicketCard(ticketsHarness, fixture.eventTitle);
    await confirmTransfer(ticketsHarness, card, fixture.recipientEmail);
    await expect
      .poll(() => ticketsHarness.hasTransferSuccess(), {timeout: 15000})
      .toBe(true);

    const emailHarness = new EmailHarness(page, convexHelper);
    await emailHarness.navigateToLatestEmail(
      fixture.senderEmail,
      new RegExp(
        `^Ticket transferred for ${escapeRegex(fixture.eventTitle)}$`,
      ),
    );
    await emailHarness.expectText('Transfer complete');
    await emailHarness.expectText(fixture.recipientEmail);
    await emailHarness.expectTextAbsent('Undo');
    await emailHarness.expectTextAbsent('$');

    await emailHarness.navigateToLatestEmail(
      fixture.recipientEmail,
      new RegExp(`^Your ticket for ${escapeRegex(fixture.eventTitle)}$`),
    );
    await emailHarness.expectText(
      `You have received a ticket to ${fixture.eventTitle}`,
    );
    await emailHarness.expectTextAbsent(fixture.senderName);
    await emailHarness.expectTextAbsent('$');
    await emailHarness.expectQRCode();
    await emailHarness.expectAttachment(
      ticketPdfFilename(fixture.eventTitle, fixture.ticketId),
    );
  });
});

interface TransferFixture {
  senderEmail: string;
  senderPassword: string;
  senderName: string;
  recipientEmail: string;
  recipientPassword: string;
  recipientName: string;
  eventTitle: string;
  ticketId: Id<'tickets'>;
}

async function seedTransferFixture(
  convexHelper: ConvexHelper,
  options: {resaleEnabled?: boolean} = {},
): Promise<TransferFixture> {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
  const senderEmail = `transfer-sender-${stamp}@test.com`;
  const senderPassword = 'SenderPass123!';
  const senderName = `Transfer Sender ${stamp}`;
  const recipientEmail = `transfer-recipient-${stamp}@test.com`;
  const recipientPassword = 'RecipientPass123!';
  const recipientName = `Transfer Recipient ${stamp}`;

  const sender = await convexHelper.action(
    api.testing.users_node.seedUserAndGetTokens,
    {
      email: senderEmail,
      password: senderPassword,
      name: senderName,
    },
  );
  await convexHelper.action(api.testing.users_node.seedUserAndGetTokens, {
    email: recipientEmail,
    password: recipientPassword,
    name: recipientName,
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
    resaleEnabled: options.resaleEnabled ?? false,
  });

  const ticketId = await convexHelper.mutation(api.testing.tickets.seedTicket, {
    userId: sender.userId as Id<'users'>,
    eventId: eventId as Id<'events'>,
    status: 'valid',
    tier: 'regular',
    trustSource: 'open_access',
  });

  return {
    senderEmail,
    senderPassword,
    senderName,
    recipientEmail,
    recipientPassword,
    recipientName,
    eventTitle,
    ticketId: ticketId as Id<'tickets'>,
  };
}

async function waitForTicketCard(
  ticketsHarness: ZardTicketsHarness,
  eventTitle: string,
) {
  await expect
    .poll(() => ticketsHarness.getTicketCardByEventTitle(eventTitle), {
      timeout: 30000,
      message: `Ticket card for "${eventTitle}" not found`,
    })
    .toBeTruthy();
  const card = await ticketsHarness.getTicketCardByEventTitle(eventTitle);
  if (!card) throw new Error(`Ticket card for "${eventTitle}" not found`);
  return card;
}

type TicketCard = NonNullable<
  Awaited<ReturnType<ZardTicketsHarness['getTicketCardByEventTitle']>>
>;

async function confirmTransfer(
  ticketsHarness: ZardTicketsHarness,
  card: TicketCard,
  recipientEmail: string,
): Promise<void> {
  await expect
    .poll(() => card.hasTransferButton(), {timeout: 10000})
    .toBe(true);
  await card.clickTransferButton();
  await expect.poll(() => card.hasTransferPanel(), {timeout: 10000}).toBe(true);
  await card.enterTransferEmail(recipientEmail);
  await card.clickValidateTransferRecipient();
  await expect
    .poll(() => ticketsHarness.hasTransferConfirmationDialog(), {
      timeout: 10000,
    })
    .toBe(true);
  await ticketsHarness.clickConfirmTransferDialog();
  await expect
    .poll(() => ticketsHarness.hasTransferSuccess(), {timeout: 15000})
    .toBe(true);
}

async function getTicketScanToken(
  convexHelper: ConvexHelper,
  ticketId: Id<'tickets'>,
): Promise<string> {
  const token = (await convexHelper.query(
    api.testing.transfers.getTicketScanTokenForTest,
    {ticketId},
  )) as string | null;
  if (!token) throw new Error('Ticket has no scan token');
  return token;
}

async function feedScanner(page: Page, payload: string): Promise<void> {
  await page.evaluate((data) => {
    const host = document.querySelector('app-check-in-scanner');
    if (!host) throw new Error('app-check-in-scanner is not in the DOM');
    const ng = (
      window as unknown as {
        ng?: {getComponent: (element: Element) => unknown};
      }
    ).ng;
    if (!ng?.getComponent) {
      throw new Error('window.ng.getComponent is unavailable');
    }
    const component = ng.getComponent(host) as {
      handleQRCodeDetected: (value: string) => void;
    };
    component.handleQRCodeDetected(data);
  }, payload);
}

function ticketPdfFilename(eventTitle: string, ticketId: string): string {
  return `ticket-${eventTitle.replace(/\s+/g, '-').toLowerCase()}-${ticketId.substring(0, 8)}.pdf`;
}

const QR_SCANNER_DIR = path.join(__dirname, '../node_modules/qr-scanner');
const QR_SCANNER_UMD_PATH = path.join(QR_SCANNER_DIR, 'qr-scanner.umd.min.js');
const QR_SCANNER_WORKER_PATH = path.join(
  QR_SCANNER_DIR,
  'qr-scanner-worker.min.js',
);
let qrScannerUmd: string | null = null;
let qrScannerWorker: string | null = null;
const qrScannerWorkerRouted = new WeakSet<Page>();

function qrScannerBundle(): string {
  if (qrScannerUmd === null) {
    qrScannerUmd = fs.readFileSync(QR_SCANNER_UMD_PATH, 'utf8');
  }
  return qrScannerUmd;
}

function qrScannerWorkerBundle(): string {
  if (qrScannerWorker === null) {
    qrScannerWorker = fs.readFileSync(QR_SCANNER_WORKER_PATH, 'utf8');
  }
  return qrScannerWorker;
}

async function decodeQrImage(
  page: Page,
  imageSrc: string | null,
): Promise<string> {
  if (!imageSrc) throw new Error('QR image has no src');
  // The UMD build loads its worker as a module from the page's origin. The
  // Angular dev server does not serve the package file, so fulfil that request
  // from the installed bundle instead of copying anything into `public/`.
  if (!qrScannerWorkerRouted.has(page)) {
    await page.route('**/qr-scanner-worker.min.js', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: qrScannerWorkerBundle(),
      });
    });
    qrScannerWorkerRouted.add(page);
  }
  await page.addScriptTag({content: qrScannerBundle()});
  return await page.evaluate(async (src) => {
    const scanner = (
      window as unknown as {
        QrScanner?: {scanImage: (image: string) => Promise<string>};
      }
    ).QrScanner;
    if (!scanner) throw new Error('QrScanner UMD bundle did not load');
    return await scanner.scanImage(src);
  }, imageSrc);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
