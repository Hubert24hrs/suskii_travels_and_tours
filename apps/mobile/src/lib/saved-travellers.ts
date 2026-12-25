import {
  checkPassengers,
  type CheckoutDraft,
  type ItineraryFacts,
  type PassengerDraft,
} from '@suskii/shared';

import type { Schemas } from './api';

export type SavedTraveller = Schemas['Traveller'];

/** A checkout card filled from a saved traveller (ADR-015). */
export interface FilledFrom {
  travellerId: string;
  /** Last characters of the stored passport this booking uses; null when it uses none. */
  passportHint: string | null;
}

/**
 * Saved travellers who can take this place: the right age for it on the trip's dates, and the
 * nationality a visa was checked for. The API checks both again.
 */
export function travellersFor(
  travellers: readonly SavedTraveller[],
  type: PassengerDraft['type'],
  facts: ItineraryFacts | null,
  nationality: string | null,
): SavedTraveller[] {
  return travellers.filter((traveller) => {
    if (nationality && traveller.nationality !== nationality) return false;
    if (!facts) return true;
    const { errors } = checkPassengers(
      [{ type, dateOfBirth: traveller.dateOfBirth, document: null }],
      facts,
    );
    return !errors.some((issue) => issue.path[0] === 'dateOfBirth');
  });
}

/**
 * What choosing a saved traveller puts in the card. The stored passport is used only where the
 * trip needs one; its number stays on the server, so the card shows its country and expiry only.
 */
export function fillFrom(
  traveller: SavedTraveller,
  passportRequired: boolean,
): { patch: Partial<PassengerDraft>; filled: FilledFrom } {
  const document = passportRequired ? traveller.document : null;
  return {
    patch: {
      title: traveller.title,
      gender: traveller.gender,
      givenNames: traveller.givenNames,
      surname: traveller.surname,
      dateOfBirth: traveller.dateOfBirth,
      nationality: traveller.nationality,
      passportNumber: '',
      issuingCountry: document?.issuingCountry ?? '',
      passportExpiry: document?.expiryDate ?? '',
    },
    filled: { travellerId: traveller.id, passportHint: document?.hint ?? null },
  };
}

/** Fields that say who the traveller is, or which passport they hold. */
const IDENTITY = [
  'givenNames',
  'surname',
  'dateOfBirth',
  'nationality',
  'passportNumber',
  'issuingCountry',
  'passportExpiry',
] as const;

/** An edit after which the card may be another person or passport: the stored one is dropped. */
export const changesIdentity = (
  passenger: PassengerDraft,
  patch: Partial<PassengerDraft>,
): boolean =>
  IDENTITY.some((field) => patch[field] !== undefined && patch[field] !== passenger[field]);

/** Stands in for a number this phone never sees, so the form's own checks run on the rest. */
const STORED_NUMBER = 'STORED';

/** The draft as the form checks it: a card using a stored passport has its number. */
export function withStoredPassports(
  draft: CheckoutDraft,
  filled: Readonly<Record<number, FilledFrom>>,
): CheckoutDraft {
  return {
    ...draft,
    passengers: draft.passengers.map((passenger, index) =>
      filled[index]?.passportHint ? { ...passenger, passportNumber: STORED_NUMBER } : passenger,
    ),
  };
}
