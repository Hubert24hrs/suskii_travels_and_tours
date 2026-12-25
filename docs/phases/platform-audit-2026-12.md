# Platform audit, December 2026 (ADR-125)

The owner asked for an audit of the whole platform, its bugs fixed, features that make it stand out,
and an answer to "do we publish on the Play Store, or add more features?".

## How it was done

The API, the sweeps, the website, the console and the app were read for faults, one area at a time.
A finding was fixed only after its cause was confirmed in the code. `CHANGELOG.md` lists the fixes;
ADR-125 records the rules that changed.

## Outcome

- Regression tests were added for the faults in money, booking, sign-in and moderation.
- Known gap: when the answer to the first booking request is lost and the traveller then changes
  details, the first booking stays unpaid until it expires. It charges nothing.
- Known gap: a bus booking cannot have its details changed after the first attempt to pay, because
  its seats belong to that booking. The page says so and links to the booking.
- New strings in French, Swahili, Arabic and Portuguese wait for a native speaker's review.

## Before the Play Store

The platform has the features it needs to launch. What is missing cannot be written in code: the
accounts, keys, texts and real stock in [going-live](../owner/going-live.md) and the
[launch checklist](../owner/launch-checklist.md). The order that wastes least:

1. A Google Play developer account, the final application id (`com.suskii.travels` is a
   placeholder and can never change after the first upload), and an internal testing release.
2. Firebase for push (`GOOGLE_SERVICES_JSON`) and Play Integrity, tested on that release.
3. Live keys: Paystack, a flight supplier, email and texts; a production domain and backend.
4. The privacy policy, terms and data safety form, checked by counsel.
5. A closed test, then production.
