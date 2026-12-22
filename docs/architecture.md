# Architecture

The extension has no build step. Chrome loads its JavaScript files directly,
without a bundler or a language conversion step. Its parts run in separate
places, described below. Each has its own variables. They exchange messages
through Chrome's extension APIs and use `chrome.storage.local` for saved data.

Follow a scan from the [scanner reader](#execution-contexts) through [catalogue lookup](#nvc-catalogue-readiness-and-refresh) to [the tray](#workflows) or [Panorama](#panorama-autofill-sequence). For interrupted work, check [pending scans](#pending-scanner-scans) and [what happens after a pause or lock](#resume-on-the-original-multiple-grid).

## Finding the code for a Multiple Immunizations visit

Paths in this table are relative to `apps/extension/`. The manifest lists the chart files in load order. The service worker loads its files from `background.js`.

| Question from the clinic                                   | Where to look                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Which scan did the nurse keep in the grid?                 | `multiple/repeated-grid.js` presents the choices. `multiple/repeated-grid-removal.js` verifies the selected grid change and updates the tray.                                                                                                                                 |
| How does VaxLink follow detail navigation?                 | `multiple/form-actions.js` and `multiple/navigation.js` capture the native action and its outgoing control. `multiple/session.js` reads the new form and carries out the decision while the same visit owns the detail.                                                       |
| Why did the scan match this detail?                        | `multiple/detail-match.js` describes how each remaining row relates to the open detail. `chooseNextDetailAction` in `multiple/detail-decision.js` applies the same rules in Panorama and in the local Debug viewer.                                                           |
| Why is the Lot blank, or why did it stay selected?         | `chart/lot-options.js` reads the available choices. `chart/lot-selection.js` writes and confirms a selection. `chart/lot-search.js` handles the end of a search. `multiple/detail-lot.js` checks whether a conflicting default belongs to the open detail before clearing it. |
| What stops a late reply from writing to a different chart? | `chart/write-ownership.js` checks which fill owns the form. The Multiple session also checks its current work after a route or reservation reply. A focus change or a new native action can stop that work immediately.                                                       |
| Was the exact dose removed, and can it be restored?        | `worker/tray/dose-reservations.js` owns reservation changes. `worker/tray/skipped-doses.js` owns removal and restoration of an unused scan. `chart/tray-rows.js` presents the saved rows.                                                                                     |
| What does Debug tell support?                              | `debug/event-fields.js` lists the allowed event details. `recent-activity.js` records and exports them. `worker/debug.js` joins tray balances and scan references to the export. A verified form fill describes what the chart displayed before staff save in Panorama.       |

The clinic workflow stays within one chart session from Enter Details until the overview returns or staff leave the chart. The session keeps the outgoing detail long enough to identify what Next, Previous or Delete acted on. The incoming detail must have a ready replacement control before it can receive a write. The worker serializes tray changes across tabs. The HUD and notices report the resulting dose status.

### How to read a detail decision

A detail observation records facts such as whether the Agent matches visit row 2 or whether the outgoing Lot control is still visible. The chart and the offline viewer run the same decision function on those facts. The chart keeps the live controls and scan identities so it can check ownership again after a wait.

With Debug enabled, the visit records the action, reason and visit row. Readback confirms what appeared in Panorama. A worker reply confirms that a dose moved to Recent Scans. Staff save the clinical record in Panorama. See how to [replay a visit](contributing.md#replaying-a-multiple-detail-visit) and keep an observation as a regression test.

## Execution contexts

An execution context is a separate place where JavaScript runs. Keeping these
roles clear helps prevent two parts from opening the scanner or changing the
same queue independently.

### Background coordination: `background.js`

Chrome starts this background program, called a service worker, to handle
extension events and can stop it when idle. It coordinates:

- Loading, indexing, and refreshing the vaccine catalogue (NVC).
- Looking up a vaccine by lot and barcode product identifier (GTIN).
- Routing scans to supported chart tabs or retaining them when delivery fails.
- Saving Single scans before one delivery attempt, retaining uncertain scans,
  and writing tray and held-scan changes in order.
- Saving scanner capture warnings and analytics, and updating the icon and badge.
- Creating the hidden scanner host and passing scanner control requests to it.

It coordinates capture but does not own the open scanner connection.

### Hidden scanner host: `scanner-daemon.html` and `scanner-daemon.js`

An offscreen page is a hidden extension page. It hosts the scanner worker so
closing the popup does not end that worker. It passes control
requests to the worker and forwards scans and status to the background program.
It remembers the requested connection so it can restart a failed worker.

The scanner worker opens and reads the device. The host stops routing scans
as soon as Disconnect is requested and waits for the reader to confirm the
port closed. Chrome can finish opening a port after cancellation. The reader
closes that port without reading from it and retains a failed close for retry.

### Scanner reader: `scanner/scanner-daemon-worker.js`

A dedicated worker runs the scanner-reading code separately from the page. It
selects an unambiguous granted port, opens it through Chrome's Web Serial API,
and owns the live connection and reconnect attempts. `scanner/serial-provider.js`
reads incoming bytes and assembles complete scans. The worker sends those scans
and connection status back to the hidden host.

The reader tracks whether Web Serial failed while opening the port or after it
started reading. Chrome can return the same opening error for a busy port and
other device problems. Setup and the popup explain how to release the scanner
in another window or app, and the reader keeps retrying.

`scanner/serial-decoder.js` handles CDC text. `scanner/ssi-transport.js` checks
SSI packet checksums, joins barcode fragments and sends acknowledgements and
sound commands. The reader owns the serial writer so it can
acknowledge a scan while a sound command awaits its reply. Parsing vaccine
fields happens after capture.

### Panorama integration: `content.js`

Chrome loads this content script on the immunization entry paths declared for
the three Panorama hosts in `manifest.json`. If a chart opened before VaxLink
was installed or updated, refresh the chart to load the integration.
The script can read and change the page's HTML fields. Its JavaScript variables
are separate from Panorama's own variables. This separation is why a
page-library variable may be unavailable even when the page is still updating.

The integration records the extension's public ID on the chart document. When
two copies are present, both stop filling. Disable the extra copy and refresh
the chart after checking unsaved work. Local development builds and packaged
builds can fill supported Training and Production charts. Scanner capture
and local trays remain available while chart entry is blocked.

The worker checks tab addresses across the browser windows this extension can
see. A supported immunization page counts even while loading or discarded.
The worker keeps the matching tab IDs and a revision in browser-session storage.
The popup and charts use the same count for the multiple-tab notice. Automatic
scan delivery checks for one supported tab, then checks the foreground chart
and form readiness separately.

The chart integration reports the visible form and its readiness to callers.
It distinguishes provider and non-provider single forms, the Multiple grid and
the Multiple detail step. Conflicting headings or controls and unavailable
fields explain why a form is unready. Reading the same form repeatedly keeps
its delivery token. A new form, workflow or step retires the old token.

The [Panorama autofill sequence](#panorama-autofill-sequence) explains how the
integration verifies the product, stops when chart ownership changes, and
consumes a confirmed tray dose.

With **Autofill vaccine details after Enter Details** enabled, the grid holds the exact scan, row, Agent, date and foreground route. Enter Details rechecks the row and route, including after a brief loss of focus. A manual grid row keeps its place. Entering an Agent in the grid reserves the dose until the detail is verified.

**Matching the open detail.** The expected row can follow grid order when count, Agent and date agree, including after Delete. Repeated Agents can follow scan order when supported, with a notice to check the Lot. An out-of-order detail or Agent alias needs Lot evidence. The last remaining exact Agent and date can search a blank Lot. When several assignments still fit, the tray lets staff choose. Unvisited assignments remain available.

**Correcting a Lot.** Panorama can preselect its only Lot. VaxLink can clear a conflicting default when one row matches the Agent and date and the native selection and visible label agree. The scan stays pending. Staff selecting a Lot ends automatic correction. A blank field with an exact available Lot can lead to a funding choice. When VaxLink cannot verify a listed Lot, it asks staff to select and check it. A confirmed miss closes the Lot search and offers Delete on the current detail. If the local catalogue recognizes a missing Lot, Training explains the gap in its Lot list. Production offers a draft email to the Panorama Resolution Coordinator.

**Duplicate Lot entries.** Panorama can give two stock records different internal values and display the same lot and expiry for both. On a blank Lot field, Single and Multiple Details choose the first enabled exact match when the full labels, option group and funding category agree. The fill tracks the chosen option and checks the native selection and displayed label after a refresh. The warning identifies the selected entry and shows its expiry as YYYY-MM-DD. An existing matching selection is preserved. Entries with different displayed expiries still need staff review, and matches in both funding categories still prompt for a choice.

**Following Next, Previous and Delete.** All three stop the outgoing fill. Panorama may move to `#topPageAnchor` while replacing the table. VaxLink recognizes that navigation on the original active form, then checks the replacement controls, position, dose identity and worker route. The notice's Delete button rechecks the current detail and native button before submitting. The last Delete may return to the overview.

A trusted Previous or Back click can lead to the preceding detail with the same total. VaxLink leaves previously visited pages alone so staff can correct them without replaying autofill. Matching resumes on the first unvisited page. Browser history navigation does not authorize a return. Deleting a revisited detail stops automatic matching because a corrected detail may now resemble a different tray dose.

If Panorama replaces the Lot and Site controls and marks Site as required on the same step, VaxLink keeps the other doses reserved while staff correct Site. A fresh Next click on that form starts the next handoff. Debug records the last detail's **Finish** click separately from **Next**.

**Removing a scan.** Once Panorama confirms Delete, the worker checks the exact scan and release token before archiving an unused single-use dose. An identified scan released after clearing a wrong default can use the same proof as a Lot miss. An uncertain write needs review. Staff can restore an archived scan through Undo or Recent Scans. On the grid, staff can keep one repeated Agent or all rows. VaxLink checks worker archive support first, then confirms each grid clear and tray archive before moving to the next row. The HUD shows which removals are pending.

### User controls: popup

`popup.js`, `popup.html`, `popup-inventory.js`, and `popup-ui.js` provide manual
scan input and preview, workflow selection, queue and inventory controls, CSV
export, and scanner status. The popup sends fill requests to the Panorama
integration already loaded in the selected tab. Opening the popup grants no
access to the page in the current tab.

The header shows the installed version below VaxLink and provides separate
Settings and Local Activity controls. Each view uses the top bar for its title
and a close button that returns to the workflow.
Settings groups Scanner, National Vaccine Catalogue, **Record troubleshooting
details** and **Reset** under Workstation. Autofill keeps its own controls.

The **Create barcode stickers** button beside Local Activity and Settings opens
`stickers/index.html`. The editor searches the active catalogue by product name,
DIN, GTIN or lot. Compare the offered GTIN with the source package. When several GTINs fit a
product, choose the one on the package. The editor shows NVC package information
where available and labels reviewed local corrections separately. You can also
enter package details manually.

Before printing, the worker parses the actual GS1 payload and resolves the
product and lot from its encoded fields. The editor shows whether the catalogue
agrees with the selection and any difference between printed and compatible
catalogue expiry. A manual sticker is marked unverified. Preview, print and PDF
use the same label image and sheet positions. A product-only sticker carries the
GTIN for Inventory identification. Immunization still requires an original
scanned lot. A date entered separately in the tray stays distinct from a date
encoded in the barcode or found in the catalogue.

[See the sticker preview and printing instructions](scanner-quick-guide.md#print-barcode-stickers).

`scanner-settings.js` provides connection controls directly within the Scanner
section. It shows the saved device and gets current connection status from the
reader. When the reader does not reply, Settings shows the last known capture
time in the status tooltip if available. The popup sends connection requests
to the background. **Reconnect** resumes capture with the saved device.
**Disconnect** stops capture and keeps the selection. Settings also provides a test for a saved scanner.

Under **Scanner**, **Set up** or **Change scanner** opens a temporary standard browser window
(`scanner-pairing.html` and `scanner-pairing.js`). Chromium needs its extensions
toolbar to display the device chooser. Opening setup again brings the same
setup page forward while it is still open. Staff click **Connect scanner** and choose a
device. Cancelling the chooser leaves the current scanner connected. When
replacing a scanner, the background waits for the existing port to close before
saving the new device and starting capture. For USB CDC, setup closes when
the reader opens the port. For Live feedback, the chosen port first opens in the isolated scanner test.
The worker saves the new scanner and enables capture when staff choose
**Use this scanner**. It checks that the selected port is still connected in
test mode and has returned an SSI capabilities reply or delivered an SSI barcode.
The reply confirms communication. A sample scan also checks barcode delivery.
Closing setup first restores the previous capture setting.

The **Test scanner** shortcut in Settings opens the same window and pauses
regular capture. Test scans stay out of charts and trays. In Live feedback,
the test reports an SSI command reply and a sample sent in SSI packet format
separately. **Finish test** and closing the window both restore the previous
capture setting, even if no sample arrived. If capture was off, the scanner
stays disconnected.

National Vaccine Catalogue shows its version and release date. **Recheck**
checks for updates. Loading and check errors appear in the same card.

Autofill has separate switches for administration date, administration time,
Reason for Immunization and Consent for Service. Each defaults to on unless
staff disable that field. Date and time use the local
time when form filling starts, for both live scans and tray items. A fill keeps
that timestamp through retries and rerenders. The scan timestamp remains scan
history and is not used as the administration timestamp. The Multiple
Immunizations entry grid fills only its date field; detail forms can fill both
fields. Disabled fields keep their existing values. A separate, optional note can fill an empty Comments field.

The Autofill settings can ask for funding before VaxLink searches for a lot.
With automatic funding enabled, VaxLink checks the current Lot list and uses
a sole match. If both funding categories list the lot, staff choose one.
VaxLink keeps an existing category and waits for the Lot list to change after
a category change. After a miss in one category, staff can try the other.

**Deduct doses from the Immunization tray after verified autofill** is on by
default. Turn it off to keep tray quantities after verified Single or Multiple
autofill. Use the tray controls to update quantities manually.

If the Lot cannot be matched, VaxLink only clears a different selection it can
attribute to the current fill. On a carried detail step this includes the only
enabled Lot for the assigned Agent. After a final miss on a Single form it
clears an Agent it selected on a blank form, even if the Lot is already empty.
It rechecks the current controls after clearing and can clear the same restored
selection once. Staff selections and persistent mismatches need review. When the
product matches but another field does not settle, the chart names the fields
staff need to check.

An unidentified product raises a warning at scan time. On a saved tray row,
an amber triangle shows the issue on hover. When the scan supports a
draft, clicking the triangle opens that row's menu and focuses the first
report action. Dismissing a scan notice keeps the draft available in the
menu. A confirmed catalogue miss can also open an email draft from the chart.
If the catalogue matched and Panorama could not find the lot, the
chart offers a draft for the Panorama support contact. Staff choose that
recipient, review the vaccine details, and decide whether to send.

The worker keeps the NVC concept, generic code and resolution source with an
enriched scan. The chart, Immunization tray and catalogue audit share the
product-to-Agent decision in `shared/panorama-agent-mapping.js`. They load
`shared/panorama-agent-codes.js` synchronously for generic codes that identify
one exact Agent. These translations are independent of the versioned NVC
overlay. Other products can require formulation or route evidence. The chart
checks the clinical lot, limits selection to the exact Agent where required,
and verifies the Panorama control after selection. The Immunization tray and
held scans offer a support draft when an identified product has no supported
Agent mapping. An unmatched scanned lot can still carry a verified product
identity.

Local Activity is available from the header and shows a table with Today and All
time columns. **Download JSON** exports all recorded days since the last reset. The popup reports
activity and starts downloads. The background worker saves the daily totals and
prepares the summaries and JSON export. The totals describe extension activity,
and staff verify and save clinical records in Panorama.

`shared/activity-events.js` translates barcode, catalogue lookup, funding and
locked-batch resume observations into usage counts when the workflow tracks them.
It submits the count as soon as the event occurs. Debug can then record details
from the same observation, including product identifiers where its schema permits.
`worker/event-store.js` orders reads and writes separately for each history.
Local Activity uses local storage for daily totals. Packaged Alpha also uses local
storage for Debug rows. Production and development keep Debug in session storage.

The **Reset** dialog lets staff choose Local Activity counts, the Debug log,
HUD position, Recent Scans, both trays or saved scanners. Forgetting scanners
uses the same scanner shutdown and serial permission cleanup as a full reset.
Clearing counts keeps the existing
workstation identifier and label. Recent Scans includes held scans, reusable lots
and removed-dose history. Clearing both trays removes their rows and the
receipts used to restore a deducted dose. Reset includes doses awaiting review
and doses confirmed inactive. A live or unconfirmed fill blocks the reset.
Staff can clear the Debug log while
keeping their recording preference, or restore the chart tray's default
position while keeping its visibility preference.

A packaged upgrade from 1.x to 2.0 clears local data, settings and saved
scanner selections before the worker starts scanning. Staff pair their scanner
again. Updates between 2.0 release candidates skip this reset, but compatibility
between preview builds is not guaranteed. Local Activity rejects mixed 1.x and
2.0 counts because the daily totals cannot be separated by release.

### Troubleshooting logs

Packaged Alpha starts with Debug on. When the log already contains events, the worker adds
`debug_session_started` the first time it observes a new extension session.
A browser restart, extension reload or extension update can start a new
session. The timestamp records when the worker observed the change. Production and development start with Debug off.
A saved preference overrides the starting value. The **Record troubleshooting
details** checkbox is directly in Workstation. The download and support
controls appear while recording is on or on the dedicated support page.
Turning Debug off clears the retained details. The export
includes the build, autofill settings at download, and the observed route and
chart checks. The export groups related events by operation. For a physical
scan, barcode and lookup events can identify the scanned product fields and
the catalogue version that returned a match or miss. A lookup can include
product and lot statuses, the source of identification, public concept and
generic codes, and matching Agent rule positions in table order, starting at
zero. Popup lookup events can include scanned barcode identifiers or a
catalogue-confirmed lot for manually entered input.
For unreadable input,
Debug records a parser reason and length and can retain a recognized product
identifier. Chart field checks record statuses, and repeated
observations are summarized. Detail readbacks record the funding radio, the native
and visible Reason selections, time completeness, and which controls or Lot options
changed between samples. Grid handoff events record the Enter Details click,
the visible step and total, the matching row when known, the Lot evidence,
and why VaxLink stopped carrying an assignment. Next, Previous and Delete record whether
VaxLink expected the transition and how it handled the history event. A counted
assignment records whether the worker confirmed its release. A tray choice and
other staff interaction have separate events. Debug records lock and unlock
and why the worker offers or declines a batch.
The two scheduled late checks record their outcomes if
the page is still running. A completed request has a source label when the page
exposes its JSF callback and the source belongs to the observed form. Otherwise
the cause of a replacement is unknown. The log holds up to 3,000 events or 1 MiB, whichever comes first.

The Debug download includes a tray snapshot and the recent-removal list at
export. A session-specific scan reference links grid assignments and archive
results to the saved scans. Legacy rows without a recognized scan ID have a
null reference. The snapshot gives the full tray count and details for up to
250 rows. The timeline records storage counts, rendered HUD counts, repeat-row
choices, missing-Lot button actions and field categories that Panorama marks
invalid. The `tray_use` and `tray_clear` events record popup or HUD actions.
A `confirm_requested` result means the clear prompt opened. The control can
also record when the prompt timed out, closed, or stopped because the tray
changed. The worker compares the confirmed row order, IDs, and dose counts and
pin states against storage. It checks live reservations in the same write queue.
A `tray_mutation` result of `cleared` confirms that the worker saved
an empty tray. A `write_failed` result means that storage write failed.
The same event records dose deductions, removals and rejected clears.
For a physical scan, the `scan` outcome can distinguish a saved tray row, a
grid assignment, a missing lot or a fill awaiting verification. Read the
outcome alongside the `decision` field to trace the scan. Notification events
record category changes as notices appear, disappear or replace one another.
New events carry a worker receipt time and, when recorded at the source, an
observation time. Field values, reservation tokens and patient identifiers are
excluded from these additions.

### Entering and reviewing scans

Immunization and Inventory show **Set up scanner** when no scanner is
configured or permission needs to be granted again. It opens Settings,
expands Workstation and focuses Scanner. **Continue without scanner** allows
manual input and access to saved queues for the current popup.

In either tray, **⋯ → Add by text** opens batch entry. Both trays accept commas
or line breaks as separators and retain commas in quoted barcodes. The parser,
catalogue lookup and background queue writer preserve entry order. After a
partial save, the failed entries remain for correction. An unconfirmed save
leaves the draft open. Each row offers **Show barcode** and **Copy barcode**
when the original text is available. **Discard** removes the item from the
list where staff chose it. Discarding history leaves tray quantities intact. New Immunization entries
require a lot number. VaxLink checks the earliest available expiry for chart
entry. Staff can confirm adding an expired lot for reference. Inventory keeps
expired lots for stock checks and supports CSV export.

An Immunization tray row without a quantity defaults to one use. Only a
pinned row bypasses dose reservations. Staff can pin a single-use row for
reuse or enter the number of remaining doses. The background
checks the saved dose fields before applying the change, so a quantity edit
does not overwrite a use that already occurred. The popup refreshes **Use**
when the tray or active chart changes. Its availability check can identify a
reservation the current Detail step can release. Choosing **Use** still
requires a current form token and the worker checks the saved reservation.
Inventory retains its CSV
columns.

The background can reserve a counted dose for one chart document. It accepts
another reservation only when the saved quantity still covers it. A chart
can release its own reservation before it touches any fields. If a field may
have changed, staff check the original chart before returning the dose or
recording it as used. A missing response leaves the dose held. The tray shows
**In progress** for an active reservation.
When a write is uncertain, the notification asks whether to remove one dose
or keep it. **Recorded?** reopens that question. The popup and chart tray can answer a dose
marked for review. The chart tray can also offer review after the worker
confirms the original document is inactive. Each answer applies to the shown
reservation only. **Clear tray** can open the dose question and leaves it open
on a repeat click. An active assignment blocks Clear until it is resolved.
The worker checks the remaining rows again when staff confirm a clear.
After a Single lot miss, verified cleanup with no earlier lot selection
returns the dose to **Use**. An uninterrupted Multiple detail miss can
also release a dose when the lot was left unchanged. A verified fill updates
the tray count. Panorama save confirmation is separate.
After a confirmed Delete, an exact unused single-use scan can move out of the
tray and into the list of removed scans in one local storage update. Undo and
Recent Scans restore the same scan once. Other reservations stay available
for later details on the same chart.
Debug records the numbered grid row, whether it carried into Enter Details,
and the matching detail step or the reason the assignment was released.
It records when scan order was used to match repeats. It also records staff
selecting Reset, Next, Previous or Delete in Multiple Immunizations. For a tracked
Next, Previous or Delete, it can record the observed step change or an unconfirmed
transition.

### Scanner feedback

A hardware scan travels from the scanner worker through the hidden host to the
background program. The background saves it to a tray or retains it in the
held-scan inbox before delivery to a ready single form. The chart reports
what happened on that form. Inventory uses the local catalogue when available and saves the
barcode while a download is pending. Saved rows keep the lookup result and the
catalogue version when known. Scanner acknowledgement follows the saved row
without waiting for Local Activity counts.

The live Zebra DS8178 profile uses SSI packets over USB CDC. The port reader
acknowledges complete, valid transport packets promptly. The background checks a
new barcode against the available catalogue and expiry dates independently of
chart delivery. The worker can send one fixed result sound on the same
connection. A transport acknowledgement confirms receipt by the port reader,
and a result sound describes the barcode check. Queue saving and Panorama
saving are separate steps. The isolated scanner test can request the same three
sounds directly without sending sample scans to workflows.

Recognized and Expired each use one scanner preset. Needs attention uses two
ordered SSI commands for a long high beep and a long low beep. VaxLink targets
350 ms between command starts to approximate the rhythm of the scanner’s
three long low beeps. The scanner controls the actual tone lengths and the
spacing in its Expired preset.

The long-range Zebra profile uses USB CDC with a line ending after every
barcode. It preserves the arrival order and repeated barcodes in the selected
workflow tray for review, and holds arrivals that could not be added. It leaves
charts alone and sends no result sounds. Stored scans carry VaxLink’s receipt
time. Existing USB CDC profiles keep their usual delivery behaviour.

## Shared helpers

- **`shared/gs1-parser.js`** reads the tagged fields in GS1 barcodes, such as
  product identifier, lot, expiry, and serial number. Background, content, and
  popup code use this parser. Group separators and parenthesized field markers
  delimit variable-length values. Unsupported fields are skipped through the
  next boundary, so digits in a serial or packaging code cannot supply a lot.
  **`popup-parser.js`** adapts popup input, including
  manual input formats, and supplies expiry-status helpers.
- **`shared/expiry-date.js`** validates calendar dates and counts days without
  daylight-saving shifts. Background, content, and popup code share it.
- **`panorama-agent-rules.js`** contains ordered text rules for manual input
  and lots without a generic code. Debug also uses the rule order.
- **`shared/scan-data.js`** builds tray records for both popup and scanner input.
  An unknown Inventory quantity stays blank. Immunization defaults to one dose.
  **`popup-inventory.js`** manages the popup display and CSV columns, requesting
  saved row changes through the background writer.
- **`scanner/scanner-daemon-protocol.js`** defines scanner commands and saved status.
  **`scanner/scanner-daemon-shared.js`** supplies port selection and status display helpers. **`scanner/serial-profiles.js`** holds device settings, and
  **`scanner/scanner-lock-session.js`** holds lock-session metadata helpers.

## Key storage keys

| Key                                     | Writers         | Purpose                                            |
| --------------------------------------- | --------------- | -------------------------------------------------- |
| `multiple_inject_queue_v1`              | background      | Immunization tray rows                             |
| `inventory_scan_batch_v1`               | background      | Inventory tray rows                                |
| `vaxlink_pending_scan_inbox_v1`         | background      | Scans held for staff review                        |
| `vaxlink_scanner_capture_error_v1`      | background      | Latest capture warning ID awaiting acknowledgement |
| `vaxlink_scanner_status_snapshot_v1`    | background      | Last saved scanner status and capture history      |
| `nvc_bundle_override`                   | background      | Cached NVC catalogue                               |
| `vaxlink_administered_date_autofill_v1` | popup           | Date Administered autofill preference              |
| `vaxlink_administered_time_autofill_v1` | popup           | Time Administered autofill preference              |
| `vaxlink_reason_autofill_v1`            | popup           | Reason for Immunization autofill preference        |
| `vaxlink_consent_autofill_v1`           | popup           | Consent for Service autofill preference            |
| `vaxlink_immunization_notes_enabled_v1` | popup           | Opt-in for filling empty immunization notes        |
| `vaxlink_immunization_notes_text_v1`    | popup           | Reusable note text for this browser profile        |
| `vaxlink_workflow_mode_v1`              | popup + content | Current workflow mode                              |
| `vaxlink_analytics_v1`                  | background      | Local Activity daily totals                        |

Queue appends, popup edits, HUD removals, and dose consumption share the
background writer. Each change reads the latest rows after earlier writes finish,
so it cannot overwrite a scan appended while another context was editing.
Only the extension popup and supported Panorama main frames can request these
edits. Mutation messages require record arrays for adds and IDs for targeted
changes.

## NVC catalogue readiness and refresh

The background worker loads a valid saved catalogue before checking the network.
Startup, alarm, and manual refreshes share one download. A new catalogue must
pass the checks, build usable lot and vaccine-name indexes with at least one reachable vaccine
identity, and save successfully
before it replaces the working catalogue. Downloads use only the official HTTPS
endpoint and reject redirects. SHA-256 identifies local content; it does not
prove who published it.

The worker indexes the optional GTIN CodeSystem by the exact 14-digit identifier.
It joins each GTIN’s DIN to the associated tradename concepts and checks the scanned
lot against the catalogue’s batch records. An older catalogue can still resolve
a product through its lot. A compatible batch can narrow a shared DIN to one
presentation. Only a compatible batch supplies a catalogue expiry. The barcode
expiry stays on the scan and either date can block use.

The worker reads WDGPH's packaged FHIR catalogue overlay when it prepares the
official indexes. It holds package and lot associations, presentation labels
and reviewed equivalences. A label requires the expected tradename and generic.
An equivalence requires the full set of tradenames on the DIN and agreement on
clinical fields. It cannot select a manufacturer. Panorama Agent translations
remain separate. A DIN alone cannot select an Agent.

The extension reads the NVC release from the cached lot CodeSystem. Only
rules whose `nvcVersions` intervals include that release can supply a
correction. A missing version or conflicting evidence leaves the correction
unapplied. The PR that introduced each rule records the supporting evidence.

A reviewed local lot can identify the product by exact printed lot number
alone (`nvc_product_source: lot_addition`). If a GTIN is present, it must
independently identify the same DIN, tradename and generic. An unknown or
ambiguous package cannot use the lot to resolve the product. A disagreement
blocks chart use. Any NVC record for the number takes precedence, and
duplicate local claims are rejected.

A local review adds `nvc_lot_source: lot_addition` while the NVC lot status
stays `missing`.
It supplies no expiry and never confirms a Panorama selection. The notice
prompts staff to check the package instead of reporting the same lot again.

Some products that Panorama records, such as the Tubersol skin test, are not
in the NVC. A reviewed `vaxlink-products` entry supplies the product for its
DIN, and GTIN and lot additions can name it. Its SNOMED CT concept selects the
Panorama Agent through `shared/panorama-agent-codes.js`. The entry applies only
while the NVC has no product for the DIN. Once the NVC lists the DIN, the local
product and the rules that name it stop applying, and the audit flags them for
review.

A new extension can apply an updated overlay to the same cache. The NVC
bundle, checksum and release metadata stay intact. Inventory, stickers,
chart lookups and the offline audit use the same reconciliation and resolver.

Saved scans carry separate `nvc_product_status` and `nvc_lot_status` fields,
with the resolution source, catalogue version and applicable concept and DIN.
A resolved product can enter the existing Panorama workflow with an unlisted
batch. Panorama still has to offer the intended Agent and the scanned Lot under
the selected funding category. Conflicting evidence, unresolved presentations
and unresolved duplicate lots require review before chart use. Tray and recent
lot records retain this evidence. Inventory CSV keeps its existing columns.
Debug lookup events can include the source, product and lot outcomes and bounded
candidate identifiers alongside the existing chart verification events.

The missing-lot notification policy in `shared/nvc-lot-report.js` suppresses
routine lot reports for resolved products marked as passive immunizing agents by
the NVC. The underlying lot status still controls verification.
Reports about unidentified GTINs and missing catalogue lots open an email
draft addressed only to VaxLink support. A production Panorama miss for
an NVC-matched lot still goes to a coordinator chosen by the user.

Without a usable catalogue, a lookup waits up to five seconds for the existing
initialization attempt. Downloads stop after fifteen seconds. Lookup errors use
`errorCategory`: `initializing`, `unavailable`, `invalid`, `not_found`, or `incomplete`. A matched
lot without a vaccine name or DIN reports incomplete details. Barcode
fields and queued scans remain available when vaccine details cannot be added.

`getNVCUpdateStatus` returns `state` (`ready`, `refreshing`, `unavailable`, or
`invalid`), `usable`, `usingCache`, and `freshnessDegraded`. `updatedAt` is the
last accepted download date; `lastCheckAt` is the last successful remote check;
`lastAttemptAt` includes failed attempts. These are local activity dates, not
catalogue publication dates. `lastError` contains only a controlled category:
`source`, `network`, `timeout`, `http`, `invalid`, or `storage`. A failed refresh
keeps the accepted dates, fingerprint, and indexes. The small health record is
saved alongside the existing cache so the popup can report a failed check after
the worker restarts. If storage itself fails, the current worker still reports
the failure, but saving that failure for the next restart may also fail.

The accepted indexes also hold the distinct normalized lot-code count and the
lot CodeSystem's version and publication date. These are calculated once when
loading or refreshing the catalogue; opening the popup reads only the compact
status. The saved catalogue supplies those fields again after a worker restart.
A matching content fingerprint or accepted HTTP 304 means unchanged data. Zero
added lot codes alone does not: existing vaccine information may have changed.
Popup lookups always use the background indexes so automatic and manual updates
are reflected in subsequent scans.

## Chart boundary

Chart delivery supports the two HTTPS immunization paths declared in the
manifest on `www.panorama.prod.ehealthontario.ca`,
`panorama.prod.ehealthontario.ca`, and
`trpanoramadhir.prod.ehealthontario.ca`. Chrome grants tab address access at
the host level. VaxLink filters those addresses to the declared chart paths
and compares the addresses in worker memory as charts navigate. Automatic
entry requires site access on all three hosts so the extension can account for
tabs in each window. Refresh an already-open chart if the integration is
missing.

## Workflows

Opening VaxLink from the toolbar returns to the selected tray, even if
Settings or Local Activity was open when the popup closed. A saved Single or
Multiple preference opens Immunization. Inventory captures stay in Inventory,
and a chart notice identifies that mode. Automatic entry on a single form, adding a grid row and filling details after **Enter Details** each have a separate switch.

An automatic scan needs one applicable Panorama page in the browser profile
that the extension can inspect. A supported page counts even when it has no
ready form. A ready Single form can receive the live scan when Single entry
is on. A ready Multiple grid can receive the vaccine just saved to the
Immunization tray when grid entry is on. The route checks use Chrome's IDs
and the form anchor. Staff identify the patient by checking the visible chart.
Staff can add a barcode as text and choose **Use** on an exact saved vaccine.

Select saved rows to move them between Immunization and Inventory. Drag a row's
reorder handle or use its Up and Down arrow keys. Selection stays attached to
row IDs when a scan arrives. Transfers preserve counts, get new row IDs and
require confirmation for expired stock moving to Immunization for reference.
The background writes both tray changes together and blocks transfer of a
reserved dose. A scan that finishes lookup late can be inserted ahead of later
captures without changing the order of existing rows.

Both workflows share **Recent Scans**. It displays pending scanner captures,
removed single-use scans from Multiple Immunizations and reusable lots.
The worker keeps up to 20 named product, lot and expiry combinations in
browser-session storage. Successfully saved, reusable barcode scans from
either tray and verified chart fills can enter that history. A direct chart
scan enters only when the original chart's field verification clears its
pending receipt. A verified use can also refresh the entry after it removes
the final reserved dose. History keeps the earliest date used for chart entry
and preserves distinct printed and recorded expiry evidence. The worker keeps
the original barcode in browser-session history when the scan matches the lot.
It does not store a separate serial field or any reservation with the history.
It writes the history after the tray save, so a history failure leaves the
tray save valid.

Adding a recent lot requires confirmation and checks for an existing row
in the selected tray. A removed scan is added back by its original row ID.
Immunization gets one use when staff add a reusable recent lot, and Inventory
starts with an unknown count. Lots that expire after being saved require
confirmation before addition to Immunization for reference.

## Pending scanner scans

VaxLink saves a direct single-form scan before sending it once to its original
foreground chart. The worker checks the chart build, document context, focus,
and workstation lock again after waits. Tab activation, browser window focus
changes, and workstation lock retire the active write route. The browser
session can retain the previously verified grid as a paused destination.

A pending acknowledgement means the chart started handling the scan. VaxLink
keeps the saved barcode and the original document's acknowledgement until
that chart verifies its fields. A replacement worker can check the same
delivery using that acknowledgement. A timeout,
stale build, lost focus, unavailable lock check, or unverified result leaves a
held scan for staff review. If VaxLink cannot identify the Agent for a scanned
lot, it holds the barcode before any field interaction and shows a warning.

Staff can check the original chart, export selected held scans in the Inventory
CSV format, clear the scans shown, or move selected scans to either tray. The
worker saves a move to both lists in one storage update. Scans without a readable
lot and scans awaiting chart verification stay in review during a move. Held
scans never replay automatically, including after unlock. Field verification
reflects what the browser observed. Staff still verify and save the record in
Panorama.

## Resume on the original Multiple grid

The worker associates an eligible live scanner capture with a paused grid only
when it diverted the capture to the Immunization tray before attempting chart
delivery. The association uses the tray row ID and receipt order. The browser
session retains the verified destination. Staff can switch to another app,
minimize Chrome or select an unrelated tab. A second applicable Panorama tab
or an unverified destination prevents automatic entry. A second applicable
tab retires the old offer even if it closes before staff return.

On the original visible grid, **Resume** offers eligible scans from the last 30 minutes, up to the number of available rows. **Review tray** opens the saved doses. The worker
checks the destination again and reserves each dose through the same tray
writer used by deliberate **Use**. A claim reserves the dose without deducting
it. A replaced document, form or target row ends the offer. An acknowledged
claim that never reached the chart can be released. A possible chart write
follows the original-chart review workflow.

The chart observes Agent on the same grid row, waits for a refreshed Date
control when necessary, and reads back the complete expected Date if Date
autofill is on. If the Date cannot be confirmed, the batch stops at that row.
With Date autofill off, the chart can verify Agent alone. Carry to **Enter
Details** requires a complete observed Date and verified row identity.
Checking fields and releasing a tray reservation are local extension actions.
Staff verify and save the clinical record in Panorama.

### Review after unlocking

While the workstation is locked, valid captures go straight to the selected
workflow tray. Repeated physical scans are kept, and captures retain their
original lock session even if a write finishes after unlock. The worker checks the exclusive tab, document, lock session and form anchor. The chart tab compares the visible numeric Client ID in the Panorama context header. The ID stays in memory in that tab for the handoff and any related Multiple Details work. The ID never goes to the worker, storage or debug events.

Automatic entry can start within 12 seconds of unlock on the same active form. It requires a complete, eligible batch from one uninterrupted lock and enough original empty rows. Single requires exactly one scan. The worker reserves each dose in order, and the chart checks the client and controls again before writing. A changed client stops the handoff even when Panorama reuses the page address and controls.

Otherwise **Review scans taken while locked** can offer unattempted live captures from the last 30 minutes. Staff confirm the client and select the doses. If no Client ID is available, the checklist watches for changes to the page, ignoring Panorama’s layout markers. Dismissal, **Keep in tray** and unchecked doses retire the corresponding offers without deducting doses.

Unassigned tray doses remain available through **Use** on the intended form.
Long-range arrivals stay in the tray for deliberate selection. Rejected
captures and scans with uncertain delivery stay available as pending scans in
**Recent Scans**.

When an eligible live scan goes only to the Immunization tray, the worker
stores the row ID, reason and time in browser session storage. The popup
shows the latest receipt while its row remains in the tray. The worker also
sends the reason to the original chart if it is still active.

Moving, exporting or discarding a pending scan requires a unique capture ID.
The worker also checks the barcode and capture time against the saved row.
A row with a missing or duplicate ID remains visible for review.

The pending inbox holds up to 250 scans and 1 MiB of JSON data. When either
limit is reached, VaxLink keeps the existing scans and reports that the new scan
was not saved. An unconfirmed-capture warning stays pending until staff account
for the scan and close the notice on an active Panorama chart. Check pending
scans and the intended chart before rescanning. The warning does not identify
which scan failed. Scanner delivery and persistence are not crash-proof
exactly-once operations.

## Panorama autofill sequence

VaxLink fills Agent and then checks the Lot list for the selected funding
category. It uses an existing choice. Automatic funding can select a sole
match and asks staff when both categories match. When automatic choice is off,
staff choose before the search and can try the other category after a miss.
A tray row needs a lot number before VaxLink can reserve it or fill a chart.
VaxLink verifies the selected Lot on the current widget. Panorama supplies dependent product
fields after selection. VaxLink fills the enabled Date, Time, Reason and
Consent details only after the product is confirmed and preserves entered
values. A bounded watcher handles both visible updates and quiet pages.
Browser-isolated checks for page activity are one input to this verification.

The fill stays with the original document, form, workflow and step. A staff
interaction or a changed form stops further writes. A scanner-triggered fill
also stops when its tab loses focus. On a Multiple detail step, changing the
Agent permanently stops the fill even if the original Agent returns. A delayed
first write must meet the
worker's deadline. An explicit tray choice can continue when the toolbar popup
takes focus while the chart remains visible.

Changing Holding Point can clear a filled Lot. VaxLink waits for Panorama's
refreshed Lot list, then restores a blank selection only if the same scanned
Lot is still uniquely available under the same Agent and funding category.
When the refreshed list excludes the lot, the chart explains why the field
is blank. Confirming Reset Form on the same entry can also offer to restore a
deducted dose. The worker couples each verified tray deduction with a receipt
bound to the chart document and reservation. Choosing **Add back to tray**
restores one dose and marks the receipt used in the same tray write.
Debug records the confirmed reset, the Holding Point lot check, recovery
offers and staff actions, and successful tray restores.

Using a saved dose on the Multiple grid reserves it before assigning one
empty row. VaxLink checks the same row after the Agent event. A verified grid
assignment leaves the dose in the tray for Details. If the row changes
during the attempt, check the original chart before trying the held dose again.

For a counted tray dose, the chart obtains a reservation before it writes to
Panorama. Once the watched product and detail fields stay settled, one
finalization on the current owner asks the background to consume the reservation.
The queue writer matches the token to the chart document in storage and releases
the reservation in one write. If automatic deduction is enabled when the writer
finalizes the fill, the same write decrements the count or removes the last dose.
If that write fails, the tray reports no verified use. A later repair
can restore a blank detail on the same chart without another tray write.
Staff verify and save the immunization in Panorama.

## CI

- `.github/workflows/extension-ci.yml` — checks syntax and runs tests for
  extension changes in PRs and pushes to `alpha`/`main`. Tests that need the live
  catalogue skip if it cannot be downloaded. Uploads Alpha ZIPs for prereleases
  and both channel ZIPs for stable versions. Web Store uploads are manual.
- `.github/workflows/docs.yml` — runs the locked, strict MkDocs check on
  pushes to `alpha`/`main` and pull requests.
- `.github/workflows/docs-hub-notify.yml` — opt-in notifications for `main` and
  stable-tag changes. The [release workflow](contributing.md#hub-notifications-and-versions) also notifies the PHIZ hub when it creates a stable release or Alpha prerelease.

## Constraints

- `apps/extension/nvc_bundle.json` is in `.gitignore` — never commit raw NVC
  bundle files.
- If Panorama changes a control, update the reader or writer responsible for that control in `apps/extension/chart/` or `apps/extension/multiple/`.
  Capture a fresh DOM snapshot locally to diff against (do not commit
  live-session captures — they can contain real patient data; sanitize to
  structural fragments only, as done in
  `apps/extension-tests/panorama-reason-consent.test.js`).
- `apps/extension-tests/` uses Node.js's built-in `node:test` runner (no
  Jest/Vitest). Tests must stay outside `apps/extension/` so they are never
  packaged into the Chrome Web Store upload.
- The repo-root `package.json` exists to mark the tree `"type": "module"` so
  Node parses the extension's ESM sources correctly in tests — don't delete
  it.
