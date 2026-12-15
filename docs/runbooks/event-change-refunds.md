---
title: Event Change Refunds
category: Runbooks
order: 13
description: Planned operations runbook — cancellation, postponement, reschedule, moved-event, and outside-refund handling
access: public
---

# Event Change Refunds

This runbook is for the Braket operator handling event cancellations, postponements, reschedules, venue moves, materially replaced events, and buyer refund requests. It assumes access to the Convex Dashboard, Stripe Dashboard, and the private support inbox.

This is an operations checklist, not legal advice. Use it to make the public refund policy operational.

**Refunds happen outside the app.** Braket has no refund button, no refund-request workflow, and no in-app Stripe refund call. The operator issues every refund in the Stripe Dashboard (or the organizer's own payment tool for money that never touched Braket), and the app only _reads_ Stripe's `charge.refunded` event to keep the ledger and ticket state honest.

Source of truth:

- [`terms-of-service.html`](../../frontend/src/app/features/legal/pages/terms-of-service/terms-of-service.html)
- [`payments.md`](./payments.md)
- [`stripe-connect-ops.md`](./stripe-connect-ops.md)
- [`event-status.ts`](../../shared/domain/event-status.ts)
- [California Business and Professions Code Section 22507](https://legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=BPC&sectionNum=22507.)

Current product limitation: Braket currently models event lifecycle status as `draft`, `published`, or `cancelled`. Postponed, rescheduled, moved, and replacement events are represented by edits to event fields plus operator records, not by first-class event-change rows or refund-request rows. Until that product gap is closed, the private support record is the SLA tracker.

## Policy Clock

Use these clocks for events sold through Braket:

| Situation                                                   | Required operator deadline                                                      |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Event cancelled                                             | Process full buyer refunds within 30 calendar days of cancellation.             |
| Event postponed, rescheduled, moved, or materially replaced | Process full buyer refunds within 30 calendar days of a verified buyer request. |

"Full buyer refund" means the buyer-facing ticket price paid through Braket, including mandatory Braket service fees. Stripe or a buyer's bank may take additional time to make the refund visible after the operator issues it.

## Intake A Change

Create a private support record before changing or refunding anything. Do not put attendee names, emails, refund details, or private event details in public issues.

Record these fields:

| Field               | Value                                                                     |
| ------------------- | ------------------------------------------------------------------------- |
| Case ID             | `REFUND-YYYYMMDD-N`                                                       |
| Event ID            | Convex `events._id`                                                       |
| Event title         | Current title at intake                                                   |
| Organizer           | Organizer/community and admin contact                                     |
| Change type         | cancellation, postponement, reschedule, venue move, replacement, or mixed |
| Change decided at   | Timestamp when Braket or the organizer decided/confirmed the change       |
| Refund clock starts | Cancellation timestamp, or verified request timestamp                     |
| Refund due by       | 30 calendar days after the clock starts                                   |
| Buyer scope         | all paid buyers, affected tier, specific order, or unknown                |
| Owner               | Operator handling the case                                                |
| Final status        | open, refunded, not eligible, escalated, or closed                        |

## Classify The Event Change

Use the narrowest classification that matches reality:

| Classification | Use when                                                                                  |
| -------------- | ----------------------------------------------------------------------------------------- |
| Cancellation   | The event will not happen as sold.                                                        |
| Postponement   | The event will happen later, but the new time is not final.                               |
| Reschedule     | The event has a new date or time.                                                         |
| Venue move     | The event has a new venue or location that may materially affect attendance.              |
| Replacement    | Buyers are offered another event in place of the original event.                          |
| Minor update   | The change does not materially affect attendance, such as typo fixes or small copy edits. |

When unsure whether a change is material, treat it as refund-request eligible and escalate for human review. Do not rely on the absence of a first-class `rescheduled` status in the product.

## Cancellation Workflow

1. Confirm the organizer's cancellation decision in writing or from a trusted admin channel.
2. In the admin UI, set the event status to `cancelled`.
3. Confirm public listings and checkout no longer show the event as purchasable.
4. Send a broadcast to affected buyers that states the event was cancelled and refunds will be processed.
5. Export or list completed paid orders for the event from the event management purchases panel.
6. For each completed paid order, issue the refund in the Stripe Dashboard against that order's charge/PaymentIntent, using the order's `stripeChargeId` / `stripePaymentIntentId` from the Convex Dashboard. Refund the buyer-facing amount the policy owes.
   - For a direct-charge event, issue the refund on the organizer's connected account and refund the application fee where Stripe supports it, so the connected account is credited back its portion.
   - If money never touched Braket (for example a separate Venmo/CashApp sale), the organizer refunds it outside Stripe and the app has no ledger row for it.
7. Wait for Stripe's `charge.refunded` webhook. It writes an `order_financial_events.kind = "payment_refunded"` row and marks the matching tickets `refunded` (used tickets are preserved). This is read-only reconciliation; it is not an app-issued refund.
8. If no `charge.refunded` webhook lands, or the ledger row is missing, follow [Reconcile revenue](./payments.md#reconcile-revenue) and record the manual fix in the support case.
9. Update the private support record with each order ID, Stripe refund ID, processing timestamp, and any failure.

Open checkout orders are released by the event cancellation path; they should not be charged. If Stripe later reports a paid Checkout Session after release, follow [Handle a late success after expiry](./payments.md#handle-a-late-success-after-expiry). That path records `late_payment_after_release`, leaves the ticket invalid, and alerts the operator to refund outside the app.

### Orders with a transferred ticket

A transfer clears the ticket's `orderId`, so the ticket is no longer part of the order's ticket set and is held by the recipient, not the order's owner. Because the refund is issued in Stripe rather than through an in-app action, the operator decides the amount for the order's own purchase and handles the recipient's seat separately:

1. Find the transfer. Query `ticket_transfers` for `senderId` equal to the order's `userId`, and read `status`, `ticketId`, and `recipientId`.
2. A transfer is immediate and cannot be undone. The ticket belongs to the recipient as soon as the sender confirms, so there is no pending row to reverse.
3. Refund the original buyer in Stripe for the amount the policy owes. Do not attempt to claw back the recipient's ticket; it is theirs, and any money between the two people happened outside the site.
4. Tell the buyer what was refunded. The 30-day clock keeps running while the case is open.

## Postponed, Rescheduled, Moved, Or Replaced Event Workflow

Because these changes are currently product-field edits rather than distinct lifecycle states, the operator owns communication and request tracking.

1. Confirm the exact old and new event details: date, time, venue, title, and replacement event, if any.
2. Capture a before/after snapshot in the private support record.
3. Send a broadcast to affected buyers explaining the change and the refund request deadline/process.
4. Direct refund requests to `contact@braket.gay`.
5. For each request, verify the requester against the order email, account email, ticket, or Stripe receipt detail already held by Braket.
6. Record the verified request timestamp; this starts the 30-calendar-day refund clock for that buyer.
7. Issue the refund in the Stripe Dashboard (or the organizer's external tool for off-platform money). Use the event management purchases panel only to read the order, amount, and ticket state — it has no refund action.
8. Verify `order_financial_events.kind = "payment_refunded"` for the order and confirm ticket state after the `charge.refunded` webhook lands.
9. Update the support record with order ID, refund amount, refund timestamp, and any unresolved balance.

Do not tell a buyer that a refund is unavailable only because the event row still says `published`. For this workflow, the support record and event edit history are the event-change source of truth.

## Stripe Connect Notes

For Third-Party Events, refunds run through Stripe Connect against the original payment. Because the operator issues the refund from the Stripe Dashboard rather than an app action, choose the connected account explicitly so Stripe can debit or offset it and refund applicable platform fees.

Before closing a refund case:

1. Confirm Stripe accepted the refund on the correct account (platform or connected).
2. Confirm `order_financial_events` has the `payment_refunded` row after `charge.refunded`.
3. Check whether the event has already paid out. If it has, review the connected account balance and refund impact in Stripe.
4. If Stripe reports insufficient balance, restricted account status, a dispute, or a failed refund, keep the case open and follow [Resolve a failed refund](./payments.md#resolve-a-failed-refund).

## What Not To Do

- Do not delete orders, tickets, financial events, Stripe webhook rows, payout rows, or audit logs to "undo" an event.
- Do not edit `order_financial_events` or ticket status by hand to simulate a refund; let Stripe's `charge.refunded` webhook write them, and reconcile manually only when the webhook is missing.
- Do not promise a faster bank posting time than Stripe or the buyer's bank can control.
- Do not let organizer preference override Braket's published refund policy for purchases made through Braket.
- Do not close a case with only a broadcast sent; cancellation and verified event-change refund requests need Stripe refund evidence.

## Product Follow-Up

File product work when any of these happen:

- More than one event-change refund case is handled manually in a month.
- A cancellation involves more than 25 completed paid orders.
- A reschedule, postponement, move, or replacement requires more than 10 buyer refund requests.
- Operators cannot confidently reconstruct who requested a refund and when.

The product gap to close is a first-class event-change and refund-request workflow with: change type, buyer notification, request intake, verification status, due date, and audit history. It would still not issue refunds in-app; it would track the outside refund and its reconciliation.
