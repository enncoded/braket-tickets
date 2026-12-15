import {describe, expect, it} from 'vitest';
import {
  deriveResaleSettlement,
  type DeriveSettlementInput,
} from '../lib/resale/settlement';

// Narrow the fixture types to exactly what `deriveResaleSettlement` reads.
// The `DeriveSettlementInput` contract declares the fields — if derive
// reaches for something new, TS stops us here instead of letting the test
// pass with an `undefined` field it never validated.
type SellerOrderInput = NonNullable<DeriveSettlementInput['sellerOrder']>;
type SellerFinancialInput = NonNullable<
  DeriveSettlementInput['sellerFinancial']
>;

function buildSellerOrder(
  overrides: Partial<SellerOrderInput> = {},
): SellerOrderInput {
  return {
    _id: 'order_seller' as SellerOrderInput['_id'],
    amountCents: 5000,
    quantity: 2,
    stripePaymentIntentId: 'pi_seller_1',
    ...overrides,
  };
}

function buildSellerFinancial(
  overrides: Partial<SellerFinancialInput> = {},
): SellerFinancialInput {
  return {
    orderId: 'order_seller' as SellerFinancialInput['orderId'],
    eventId: 'event_1' as SellerFinancialInput['eventId'],
    kind: 'primary',
    tier: 'regular',
    quantity: 2,
    capturedAmountCents: 5000,
    refundedAmountCents: 0,
    recognizedQuantity: 2,
    originalProcessorFeeCents: 175,
    processorFeeCents: 175,
    platformFeeCents: 0,
    lostProcessingFeeCents: 0,
    netRevenueCents: 4825,
    status: 'completed',
    createdAt: 1,
    ...overrides,
  };
}

function buildInput(overrides: {
  sellerOrder: SellerOrderInput | null;
  sellerFinancial: SellerFinancialInput | null;
  resaleFeePct?: number;
  sellerTicketOrderId?: DeriveSettlementInput['sellerTicket']['orderId'];
}): DeriveSettlementInput {
  const sellerTicketOrderId =
    'sellerTicketOrderId' in overrides
      ? overrides.sellerTicketOrderId
      : overrides.sellerOrder?._id;
  return {
    sellerTicket: {orderId: sellerTicketOrderId},
    event: {resaleFeePct: overrides.resaleFeePct ?? 4.2},
    sellerOrder: overrides.sellerOrder,
    sellerFinancial: overrides.sellerFinancial,
  };
}

describe('deriveResaleSettlement', () => {
  it('returns zeroed bookkeeping when the seller ticket has no original order', () => {
    // Complimentary / imported seat: no seller order means nothing owed.
    const settlement = deriveResaleSettlement(
      buildInput({
        sellerOrder: null,
        sellerFinancial: null,
        sellerTicketOrderId: undefined,
      }),
    );

    expect(settlement).toEqual({
      resaleFeeCents: 0,
      sellerRefundAmount: 0,
      lostProcessingFeeCents: 0,
    });
  });

  it('records the seller refund amount and resale fee', () => {
    const settlement = deriveResaleSettlement(
      buildInput({
        sellerOrder: buildSellerOrder(),
        sellerFinancial: buildSellerFinancial(),
      }),
    );

    expect(settlement.sellerRefundAmount).toBe(2395);
    expect(settlement.resaleFeeCents).toBe(105);
    expect(settlement.lostProcessingFeeCents).toBe(88);
  });

  it('records no seller refund when the fee takes the whole amount', () => {
    const settlement = deriveResaleSettlement(
      buildInput({
        sellerOrder: buildSellerOrder(),
        sellerFinancial: buildSellerFinancial(),
        resaleFeePct: 100,
      }),
    );

    expect(settlement.sellerRefundAmount).toBe(0);
    expect(settlement.resaleFeeCents).toBe(2500);
  });
});
