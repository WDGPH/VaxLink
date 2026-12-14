# Extension Debug Flow

1. `scanner-daemon.js` forwards physical captures to `background.js`.
   Manual barcode entry starts in `popup.js` and `popup-parser.js`.
2. The background saves Inventory scans and checks the active Panorama
   form for Immunization scans. Compare the selected workflow, the reported
   form and readiness, the automatic entry setting, and the route reason.
3. A ready single form gets one delivery attempt after the barcode is saved
   to the held-scan inbox. The reply can be pending while the chart works.
   Only verification from the matching chart can release a pending attempt.
   If the result is uncertain, check the original chart and the held scan.
4. The Multiple grid can receive the new saved row. The assignment keeps its
   tray dose for the detail step. Follow an explicit tray choice by row ID
   and form token. The worker writes tray changes and `popup-inventory.js`
   shows the saved state.
5. In `chart/fill-progress.js`, check the current Agent and Lot or Trade before tracing
   Date, Time, Reason and Consent. Follow the same fill when funding changes
   and the Lot list refreshes. Verify the reservation once when the chart
   settles. A later repair can fill an eligible blank field on the same
   chart. Staff check and save the Panorama record.

## Debug export

Packaged Alpha starts with Debug enabled. Production and unpacked development
start with it off. A saved preference overrides the starting value. Download the log from **Settings → Workstation** before turning recording off. Packaged Alpha retains the log across restarts. In production and development, download it before restarting Chrome or reloading the extension. Follow one operation through the captured
route, lookup, prompt, field checks and outcome. The export identifies the
installed build and settings at download. It can contain a recognized vaccine
barcode. A lookup records the parsed GTIN, lot and expiry alongside its result
and the NVC version it used, when available. Compare the product and lot
statuses, resolution source, public concept codes and any Agent rule positions
with the exported build. Rule positions start at zero and are diagnostic.
Check the chart's exact Agent and readback separately. Popup lookup events
retain parsed barcode identifiers and use catalogue-confirmed lot evidence
for manual inputs. Unreadable scans record the reason
and input length in UTF-16 code units, plus any recognized leading fixed fields.
Use fictional data when sharing an example and keep original workstation
exports out of the repository.

For Multiple details, open `scripts/detail-replay/index.html` locally and select
the visit. Follow the recorded staff action, Lot control replacement, decision
and observed result. Compare the first different decision against the same
input in the checkout. See the contributor guide for the command that extracts
one observation for a regression test.

Local Activity has separate daily totals. Compare Today or All time in the
same installation when checking counts. Turning off Debug clears its log and keeps the counts. Under **Settings → Workstation → Reset**, choose what to clear. **HUD position** restores the chart tray position. Even **Select all** leaves preferences and saved note text in place.

## Validation

Run a syntax check and the tests for the affected path. Exercise the workflow
with a fictional input. Use the workstation procedure when checking reader
permission, a Windows lock, sleep or the live training site.
