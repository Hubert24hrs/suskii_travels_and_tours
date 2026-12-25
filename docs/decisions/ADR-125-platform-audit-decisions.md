# ADR-125: Decisions of the December 2026 platform audit

- Status: Accepted
- Date: 2026-12-25
- Deciders: the owner (asked for an audit of the whole platform, its bugs fixed and useful features
  added), Claude Code (implementer)
- Amends: ADR-007, ADR-014, ADR-019, ADR-051, ADR-077, ADR-104, ADR-123

## Context

An audit read the API, the worker's sweeps, the website, the console and the app for faults that
tests did not catch. Most fixes only restore what an earlier ADR already says. The decisions below
change or sharpen a rule.

## Decisions

1. **An attempt to book that never reported back may have booked.** A paid booking whose attempt was
   cut off is tried again only with a supplier that recognises the repeat. Otherwise it goes to a
   person, with its refund waiting for approval. The same holds when any earlier attempt was unclear
   (`bookings.ticketing_unclear`), whatever a later attempt says. Why: booking a room twice costs
   more than a short wait.
2. **An answer that an offer has gone is not a supplier failure.** It does not count towards opening
   the circuit breaker, so a busy evening of sold out fares cannot take a healthy supplier away.
3. **Proving an email address for the first time removes every earlier way in**: phone, second
   factors, recovery codes and other linked providers, not only the password. Trade-off: someone
   who signed up by phone, added an address without confirming it and then resets a password by
   email adds the phone again.
4. **Every offer of an assisted quote shares one supplier offer id**, and that id finds its booking.
   A new offer ends the one before it and is refused once a booking is live.
5. **A departure is off sale before its bookings are refunded**, and a seat is claimed under a lock on
   the departure. Cancelling again finishes a cancellation that was cut short.
6. **A rental deposit can be released once the return time has passed**, when nobody collected the
   car.
7. **A moderator decides on the text they read.** The decision may carry the review's `updatedAt`
   (`readAt`); a review changed since answers 409 `review-changed`.
8. **An idempotency key belongs to one resource.** The path's ids are part of what a repeat is
   compared with. A key used just before this release and repeated just after it can answer 422; the
   client then starts again with a new key.
9. **A flight with no way back plans no combined trip.** It drops the parts chosen for the trip
   before it, and so does a change in the number of travellers.
10. **In the app, what a traveller typed or held survives going back**: the flight form, and the seats
    of a bus trip held from this phone (in memory only). The last three flight searches are kept on
    the device, like the hotel ones (ADR-097), and never sent.

## Consequences

- With Hotelbeds and Expedia a restart in the middle of a booking now needs a person. The runbook is
  `docs/runbooks/ticketing-backlog.md`.
- Two migrations, both additive: `bookings.ticketing_unclear` and an index on
  `booking_items.supplier_offer_id`.
- No new outbound host, permission or kind of personal data.
