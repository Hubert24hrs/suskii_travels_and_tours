import { Injectable, NotFoundException } from '@nestjs/common';
import type { z } from 'zod';

import { toWire } from '@suskii/shared';

import { priceItem, type ItemPayload } from '../bookings/booking-pricing';
import { fromJsonValue } from '../common/json';
import { PrismaService } from '../infra/prisma.service';
import { toPriceDto } from '../pricing/pricing.schemas';
import { PricingService } from '../pricing/pricing.service';
import { withCurrentTier } from '../prime/prime-status';

import type { ClientContext } from './client-context';
import { promoInvalid, quoteExpired } from './search.errors';
import type { promoValidationSchema } from './search.schemas';

/**
 * Applies a promo code to a quote and returns the discounted price. Redemption (and usage
 * counting) happens at payment (phase 6). Every failure looks the same to the caller.
 */
@Injectable()
export class PromoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: PricingService,
  ) {}

  async validate(
    code: string,
    quoteId: string,
    client: ClientContext,
  ): Promise<z.infer<typeof promoValidationSchema>> {
    const quote = await this.prisma.offer.findUnique({ where: { id: quoteId } });
    if (!quote) throw new NotFoundException();
    if (quote.expiresAt.getTime() <= Date.now()) throw quoteExpired();
    const promo = await this.pricing.findPromo(code, client.userId);
    if (!promo) throw promoInvalid();

    const payload = fromJsonValue<ItemPayload>(quote.payload);
    const [pricer, member] = await Promise.all([
      this.pricing.pricer(quote.vertical, quote.currency),
      // Priced as the booking will be: every product, with the tier the account has now.
      withCurrentTier(this.prisma, client),
    ]);
    const result = priceItem(pricer, payload, member, new Date(), promo);
    const discount = result.breakdown.discount;
    if (result.promo?.status !== 'applied' || !discount) throw promoInvalid();
    return {
      code: discount.code,
      discount: toWire(discount.amount),
      price: toPriceDto(result.breakdown),
    };
  }
}
