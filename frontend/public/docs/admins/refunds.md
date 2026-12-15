---
title: Refunds
category: Events
categoryOrder: 3
order: 1
description: How refunds work for ticket purchases
access: public
---

# Refunds

Sometimes you need to give someone their money back. **Braket does not issue refunds for you.** There is no refund button in the app, and buyers can't self-service a refund through Braket. You issue the refund yourself, outside the app.

## How refunds work

- **Braket payments:** refund the charge in your [Stripe Dashboard](https://dashboard.stripe.com). Find the payment by the buyer's email or the order's charge ID, then refund the amount you owe.
- **Money paid outside Braket:** if the ticket was paid for in cash, Venmo, CashApp, or another tool, return it the same way. Braket has no record of that money and nothing to reconcile.

Once you refund a Stripe payment, the app reads Stripe's refund event and marks the affected tickets `refunded` so they can't be used at the door. That keeps your payment records and payout math honest — it is not Braket issuing the refund.

## What happens when you refund in Stripe

- The ticket is deactivated. It can't be used at the door anymore.
- The buyer gets their money back on their card. Timing depends on their bank, but usually a few business days.
- The refund shows up in your event's payment records.
- If the event hasn't been paid out yet, the refund reduces the payout amount. If it has, the refund comes out of your Stripe balance.

If you refund money you took outside Braket, deactivate or void the ticket through the door process your team already uses; the app only knows about payments it processed.

## Processing fees

Stripe keeps its processing fee from the original charge when you issue a refund. The buyer gets the full ticket price back, but the fee Stripe already took is gone. Nothing we can do about that one — it's Stripe's policy.

## Refunds and the payout hold

Braket holds payouts for 3 days after an event (see [Payout schedule](./payout-schedule.md)). One reason for this hold is to cover refunds and chargebacks that come in shortly after the event.

If you refund during the hold period, the math just adjusts — less money goes out when the payout runs. If you refund after the payout has already been sent, Stripe deducts the amount from your connected account balance.

## When to refund

Up to you. Common reasons:

- Event was cancelled
- Buyer can't attend and asks nicely
- Something went wrong at the event

Braket doesn't have a platform-wide refund policy. Each community decides how to handle refund requests, and how to pay the money back.
