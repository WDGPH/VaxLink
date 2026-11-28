# Architecture

The extension has no build step. Chrome loads its JavaScript files directly,
without a bundler or a language conversion step. Its parts run in separate
places, described below. Each has its own variables. They exchange messages
through Chrome's extension APIs and use `chrome.storage.local` for saved data.

## Finding the code for a Multiple Immunizations visit

Paths in this table are relative to `apps/extension/`. The manifest lists the chart files in load order. The service worker loads its files from `background.js`.

| Question from the clinic                                   | Where to look                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Which scan did the nurse keep in the grid?                 | `multiple/repeated-grid.js` presents the choices. `multiple/repeated-grid-removal.js` verifies the selected grid change and updates the tray.                                                                                                                                 |
| What happens after Enter Details, Next or Delete?          | `multiple/form-actions.js` and `multiple/navigation.js` capture the native action and its outgoing control. `multiple/session.js` reads the new form and carries out the decision while the same visit owns the detail.                                                       |
| Why did the scan match this detail?                        | `multiple/detail-match.js` describes how each remaining row relates to the open detail. `chooseNextDetailAction` in `multiple/detail-decision.js` applies the same rules in Panorama and in the local Debug viewer.                                                           |
| Why is the Lot blank, or why did it stay selected?         | `chart/lot-options.js` reads the available choices. `chart/lot-selection.js` writes and confirms a selection. `chart/lot-search.js` handles the end of a search. `multiple/detail-lot.js` checks whether a conflicting default belongs to the open detail before clearing it. |
| What stops a late reply from writing to a different chart? | `chart/write-ownership.js` checks which fill owns the form. The Multiple session also checks its current work after a route or reservation reply. A focus change or a new native action can stop that work immediately.                                                       |
| Was the exact dose removed, and can it be restored?        | `worker/tray/dose-reservations.js` owns reservation changes. `worker/tray/skipped-doses.js` owns removal and restoration of an unused scan. `chart/tray-rows.js` presents the saved rows.                                                                                     |
| What does Debug tell support?                              | `debug/event-fields.js` lists the allowed event details. `recent-activity.js` records and exports them. `worker/debug.js` joins tray balances and scan references to the export. A verified form fill describes what the chart displayed before staff save in Panorama.       |

The clinic workflow stays within one chart session from Enter Details until the overview returns or staff leave the chart. The session keeps the outgoing detail long enough to identify what Next or Delete acted on. The incoming detail must have a ready replacement control before it can receive a write. The worker serializes tray changes across tabs. The HUD and notices report the resulting dose status.

### How to read a detail decision

A detail observation describes relationships the rules can use, such as ?the Agent matches row 2? or ?the previous Lot control is still present.? The decision function can run with those facts alone. The chart code keeps the actual controls and scan identities and checks them again after waiting for the worker. The worker confirms a tray change only after writing it to storage.

With Debug enabled, the visit records numbered observations and the action, reason and grid row chosen at the time. Later observations can carry a confirmed outcome. For example, the decision to archive a dose and the worker's reply confirming that archive are separate entries. Changes to the rules can be checked locally against the same observations. See the Multiple detail replay instructions in the contributor guide.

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

`scanner/serial-decoder.js` handles CDC text. `scanner/ssi-transport.js` checks
SSI packet checksums, joins barcode fragments and sends acknowledgements and
the three fixed sound commands. The reader owns the serial writer so it can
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
the chart after checking unsaved work. Packaged Alpha and production builds can
fill supported training and production charts. Development copies fill training
charts only. Scanner capture and local trays remain available while chart entry
is blocked.

The chart integration reports the visible form and its readiness to callers.
It distinguishes provider and non-provider single forms, the Multiple grid and
the Multiple detail step. Conflicting headings or controls and unavailable
fields explain why a form is unready. Reading the same form repeatedly keeps
its delivery token. A new form, workflow or step retires the old token.

The [Panorama autofill sequence](#panorama-autofill-sequence) explains how the
integration verifies the product, stops when chart ownership changes, and
consumes a confirmed tray dose.

A verified grid assignment keeps its exact saved dose, row, Agent, date and
foreground route. **Autofill vaccine details after Enter Details** lets VaxLink use
that assignment when the matching detail step opens. When Panorama first opens
the full list of details, the grid positions keep the scans in order, even
when two scans have the same Agent and date. A manually filled grid row keeps
its place. VaxLink checks the Agent, date and any selected Lot before filling.
After Delete, VaxLink can still use scan order if the remaining count and the
expected Agent and date agree. For rows with the same Agent and date, a notice
asks staff to check the Lot. If the count differs and multiple rows match,
staff choose the dose from the tray.
A detail outside its expected position also needs evidence of the scanned Lot.
On a newly opened detail, Panorama can preselect the only Lot it offers.
When that Lot conflicts with the scan, VaxLink can clear it if exactly one
grid row matches the Agent and date and the native selection and visible
label agree on Panorama’s default. Clearing the field leaves the scanned
dose pending. A different choice made by staff stops automatic correction.
An exact available Lot can open the funding prompt when the field is blank.
The same Lot check applies when a catalogue Agent alias connects the grid and
detail labels.
VaxLink keeps unvisited assignments available for later steps. On the final
step, the sole remaining assignment with an exact Agent and date can search an
empty Lot field. A confirmed miss clears VaxLink’s Lot search and closes its
menu. When NVC recognizes the missing Lot, training explains the gap in its lot list.
Production offers a draft email to the Panorama Resolution Coordinator. Multiple
detail also explains that completing the other immunizations may require deleting
the current entry.
Changing the grid row, the Lot or the active route stops automatic carry.
A brief loss of focus can leave assignments pending while the grid stays
visible. Enter Details still checks the original rows and active route before
filling. Staff can choose a dose on the detail step. The grid assignment
itself does not use a dose. Selecting Next or Delete stops the outgoing fill.
Next can move a chart with no URL fragment to `#topPageAnchor` while replacing
its detail table. VaxLink uses Chrome’s navigation event to identify that
fragment move on the original active form. It keeps the pending assignments,
then checks the expected position, fresh controls, dose identity and worker
route before filling the next detail.
Delete can open the next detail or return from the last detail to the
immunization overview. VaxLink checks the replacement view before archiving
the identifiable unused single-use scan. A confirmed clear of a wrong default
on an ordered detail can use the same release proof as a Lot search miss when
the Agent and date identify the outgoing scan. The worker checks the exact scan
and its release token. Undo and Recent Scans can restore it. A dose that may
have changed a chart still needs review. The repeated-Agent notice lists eligible
scans by row and Lot. Staff choose a keeper or keep all rows. Before clearing a
row, VaxLink checks that the worker supports archiving skipped scans. Each
other listed scan must have its grid clear and tray archive confirmed before
the next removal starts. The HUD marks pending removals. For an unavailable
Lot, the current detail owns one notice. Its Delete action checks the detail,
current native controls and active route before invoking Panorama’s button.

### User controls: popup

`popup.js`, `popup.html`, `popup-inventory.js`, and `popup-ui.js` provide manual
scan input and preview, workflow selection, queue and inventory controls, CSV
export, and scanner status. The popup sends fill requests to the Panorama
integration already loaded in the selected tab. Opening the popup grants no
access to the page in the current tab.

The header shows the installed version below VaxLink and provides separate
Settings and Local Activity controls. Each view uses the top bar for its title
and a close button that returns to the workflow.
Settings includes Scanner, Autofill, National Vaccine Catalogue, and Troubleshooting.
`scanner-settings.js` provides connection controls directly within the Scanner
section. It shows the saved device and gets current connection status from the
reader. When the reader does not reply, Settings shows the last known capture
time if available. The popup sends connection requests to the background. **Reconnect** resumes
capture with the saved device. **Disconnect** stops capture and keeps the
selection. **Forget** clears the selection after a confirmed stop and removes
the browser's grant if it can identify exactly one matching port.

Under **Scanner**, **Setup** opens a temporary standard browser window
(`scanner-pairing.html` and `scanner-pairing.js`). Chromium needs its extensions
toolbar to display the device chooser. Opening setup again brings the same
setup page forward while it is still open. Staff click **Connect scanner** and choose a
device. Cancelling the chooser leaves the current scanner connected. When
replacing a scanner, the background waits for the existing port to close before
saving the new device and starting capture. The setup window closes after the
hidden reader accepts the request. Settings confirms when it is connected.

After connecting a device, reopen setup and choose **Test saved
scanner**. The reader pauses regular capture and checks for a sample barcode.
It only reports whether a sample arrived. Sample scans stay out of charts and
trays. **Finish test** and closing the window both restore the previous capture
setting, even if no sample arrived. If capture was off, the scanner stays
disconnected.

National Vaccine Catalogue shows its version and release date. **Recheck**
checks for updates. Loading and check errors appear in the same card.

Autofill has four separate switches: administration date, administration time,
Reason for Immunization, and Consent for Service. Each field inherits its old
combined preference until staff set it separately. Date and time use the local
time when form filling starts, for both live scans and tray items. A fill keeps
that timestamp through retries and rerenders. The scan timestamp remains scan
history and is not used as the administration timestamp. The Multiple
Immunizations entry grid fills only its date field; detail forms can fill both
fields. Disabled fields keep their existing values.

The Autofill settings can ask for funding before VaxLink searches for a lot.
With automatic funding enabled, VaxLink checks the current Lot list and uses
a sole match. If both funding categories list the lot, staff choose one.
VaxLink keeps an existing category and waits for the Lot list to change after
a category change. After a miss in one category, staff can try the other.

If the Lot cannot be matched, VaxLink only clears a different selection it can
attribute to the current fill. On a carried detail step this includes the only
enabled Lot for the assigned Agent. After a final miss on a Single form it
clears an Agent it selected on a blank form, even if the Lot is already empty.
It rechecks the current controls after clearing and can clear the same restored
selection once. Staff selections and persistent mismatches need review. When the
product matches but another field does not settle, the chart names the fields
staff need to check.

A confirmed catalogue miss can open an email draft from a saved row or the
chart. If the catalogue matched and Panorama could not find the lot, the
chart offers a draft for the Panorama support contact. Staff choose that
recipient, review the vaccine details, and decide whether to send.

Local Activity is available from the header and shows a table with Today and All
time columns. All statistics stay visible,
with JSON export and reset buttons in one row. JSON exports cover
today in local time or all activity since the last reset. The popup reports
activity and starts downloads. The background worker saves the daily totals and
prepares the summaries and JSON export. The totals describe extension activity,
and staff verify and save clinical records in Panorama.

Troubleshooting keeps a separate session history. Packaged
Alpha starts with Debug on. Production and development start with Debug off.
A saved preference overrides the starting value. Staff can download the
retained history in Settings.
Turning Debug off clears the session details without changing Local Activity. The export
includes the build, autofill settings at download, and the observed route and
chart checks. The export groups related events by operation. It can include a
scanned vaccine barcode. Chart field checks record statuses, and repeated
observations are summarized. Detail readbacks record the funding radio, the native
and visible Reason selections, time completeness, and which controls or Lot options
changed between samples. Grid handoff events record the Enter Details click,
the visible step and total, the matching row when known, the Lot evidence,
and why VaxLink stopped carrying an assignment. Next and Delete record whether
VaxLink expected the transition and how it handled the history event. A counted
assignment records whether the worker confirmed its release. A tray choice and
other staff interaction have separate events. Debug records HUD and popup **Use** selections and
outcomes, lock and unlock, and why the worker offers or declines a batch.
The two scheduled late checks record their outcomes if
the page is still running. A completed request has a source label when the page
exposes its JSF callback and the source belongs to the observed form. Otherwise
the cause of a replacement is unknown. The session retains up to 3,000 events and 1 MiB.

The Debug download includes a tray snapshot and the recent-removal list at
export. A session-specific scan reference links grid assignments and archive
results to the saved scans. Legacy rows without a recognized scan ID have a
null reference. The snapshot gives the full tray count and details for up to
250 rows. The timeline records storage counts, rendered HUD counts, repeat-row
choices, missing-Lot button actions and field categories that Panorama marks
invalid. Tray mutation events identify the action and its source, including
manual removal, tray clear, verified dose use, and skipped-scan archiving.
Notification changes record categories as notices appear, disappear or replace
one another. New events carry a worker receipt time and, when recorded at the
source, an observation time. Field values, reservation tokens and patient
identifiers are excluded from these additions.

Immunization and Inventory show a Setup Scanner button when no scanner
is configured or permission needs to be granted again. It opens Settings with
the Scanner section expanded and focused. The small close button allows manual
input and saved queues without scanner setup. This choice lasts for the current
popup and does not change scanner capture or routing.

The Immunization and Inventory trays use **+** to open barcode text
entry in packaged and unpacked installs. They use the existing parser, catalogue
lookup, and background queue writer. Inventory accepts one barcode per line and
keeps CSV export. Entry closes after a confirmed save when the input has not
changed; failed saves and newly typed text keep the entry open. After a partial
Inventory batch save, only the failed lines remain for correction. New
Immunization entries require a lot number. If any recorded expiry date has
passed locally, VaxLink blocks chart entry. Staff can confirm adding an expired
lot by hand for reference in the tray. Inventory keeps expired lots for stock
checks.

A newly saved chart-tray row with no explicit quantity has one use. Older rows
without a count keep their existing reuse behaviour. Staff can pin an
uncounted chart row or type the number of remaining doses. The background
checks the saved dose fields before applying the change, so a quantity edit
does not overwrite a use that already occurred. Inventory retains its CSV
columns.

The background can reserve a counted dose for one chart document. It accepts
another reservation only when the saved quantity still covers it. A chart
can release its own reservation before it touches any fields. If a field may
have changed, staff check the original chart before returning the dose or
recording it as used. A missing response leaves the dose held. The chart tray shows **In progress** for an active reservation.
**Check original chart** lets staff remove one dose from the tray or keep it
when a write is uncertain or the original document is confirmed inactive.
An uninterrupted Multiple detail Lot miss can release a counted dose after
confirming an empty Lot and no prior target selection. A verified fill updates
the tray count. Panorama save confirmation is separate.
After a confirmed Delete, an exact unused single-use scan can move out of the
tray and into the list of removed scans in one local storage update. Undo and
Recent Scans restore the same scan once. Other reservations stay available
for later details on the same chart.
Debug records the numbered grid row, whether it carried into Enter Details,
and the matching detail step or the reason the assignment was released.
It records when scan order was used to match repeats. It also records staff
selecting Reset, Next or Delete in Multiple Immunizations. For a tracked
Next or Delete, it can record the observed step change or an unconfirmed
transition.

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

The long-range Zebra profile uses USB CDC with a line ending after every
barcode. It preserves the arrival order and repeated barcodes in the selected
workflow tray for review, and holds arrivals that could not be added. It leaves
charts alone and sends no result sounds. Stored scans carry VaxLink’s receipt
time. Existing USB CDC profiles keep their usual delivery behaviour.

## Shared helpers

- **`shared/gs1-parser.js`** reads the tagged fields in GS1 barcodes, such as
  product identifier, lot, expiry, and serial number. Background, content, and
  popup code use this parser. **`popup-parser.js`** adapts popup input, including
  manual input formats, and supplies expiry-status helpers.
- **`shared/expiry-date.js`** validates calendar dates and counts days without
  daylight-saving shifts. Background, content, and popup code share it.
- **`panorama-agent-rules.js`** contains the matching rules for vaccine choices.
  Chrome loads it before `content.js` on supported pages.
- **`queue-record.js`** normalizes popup queue records;
  **`popup-inventory.js`** manages the popup display and CSV columns, requesting
  saved row changes through the background writer.
- **`scanner/scanner-daemon-protocol.js`** defines scanner commands and saved status.
  **`scanner/scanner-daemon-shared.js`** supplies port selection and status display helpers. **`scanner/serial-profiles.js`** holds device settings, and
  **`scanner/scanner-lock-session.js`** holds lock-session metadata helpers.

## Key storage keys

| Key                                         | Writers         | Purpose                                       |
| ------------------------------------------- | --------------- | --------------------------------------------- |
| `multiple_inject_queue_v1`                  | background      | Immunization tray rows                        |
| `inventory_scan_batch_v1`                   | background      | Inventory tray rows                           |
| `vaxlink_pending_scan_inbox_v1`             | background      | Scans held for staff review                   |
| `vaxlink_scanner_capture_error_v1`          | background      | Capture warning awaiting acknowledgement      |
| `vaxlink_scanner_status_snapshot_v1`        | background      | Last saved scanner status and capture history |
| `nvc_bundle_override`                       | background      | Cached NVC catalogue                          |
| `vaxlink_administered_date_autofill_v1`     | popup           | Date Administered autofill preference         |
| `vaxlink_administered_time_autofill_v1`     | popup           | Time Administered autofill preference         |
| `vaxlink_administered_datetime_autofill_v1` | legacy popup    | Default for unset date and time switches      |
| `vaxlink_reason_autofill_v1`                | popup           | Reason for Immunization autofill preference   |
| `vaxlink_consent_autofill_v1`               | popup           | Consent for Service autofill preference       |
| `vaxlink_reason_consent_autofill_v1`        | legacy popup    | Default for unset reason and consent switches |
| `vaxlink_workflow_mode_v1`                  | popup + content | Current workflow mode                         |
| `vaxlink_analytics_v1`                      | background      | Local Activity daily totals                   |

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
`trpanoramadhir.prod.ehealthontario.ca`. When tab metadata is unavailable,
an existing integration can confirm a supported chart. Refresh an
already-open chart if the integration is missing.

## Workflows

VaxLink reopens the selected workflow. A saved Single or Multiple preference
opens Immunization. Inventory captures stay in Inventory, and a chart
notice identifies that mode. Each of the two automatic chart options can
be switched off independently.

A ready single form can receive the live scan when single-form entry is on.
A ready Multiple grid can receive the one vaccine just saved to the
Immunization tray when grid entry is on. If no form can take an automatic
scan, a safe scan stays in the tray. Opening a chart never uses a previously
saved row. Staff can add a barcode as text and choose **Use** on an exact
saved vaccine.

Select saved rows to move them between Immunization and Inventory. Drag a row's
reorder handle or use its Up and Down arrow keys. Selection stays attached to
row IDs when a scan arrives. Transfers preserve counts, get new row IDs and
require confirmation for expired stock moving to Immunization for reference.
The background writes both tray changes together and blocks transfer of a
reserved dose. A scan that finishes lookup late can be inserted ahead of later
captures without changing the order of existing rows.

Recent chart lots appear below both trays. The worker keeps up to 20 named
product, lot and expiry combinations in browser-session storage. A direct scan
enters that list only when the original chart's field verification clears its
pending receipt. A reserved tray dose enters the list when a verified use
removes the final dose. Each addition requires confirmation. Immunization gets
one use, and Inventory starts with an unknown count.

## Pending scanner scans

VaxLink saves a direct single-form scan before sending it once to its original
foreground chart. The worker checks the chart build, document context, focus,
and workstation lock again after waits. The focus check lasts for the current
browser session so a worker restart alone does not lose a grid assignment.
Tab activation, browser window focus changes, and workstation lock retire the
previous check.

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

While the workstation is locked, valid captures go straight to the selected
workflow tray. Repeated physical scans are kept. Captures retain their
original lock session even if a write finishes after unlock. The original
Multiple grid can fill automatically after unlock. The worker checks the
foreground document and form before offering or reserving each eligible dose
in capture order. A Single Immunization form still offers **Resume scans**
for a lock session with exactly one capture. Choosing **Use** removes that
dose from the resume list. Long-range arrivals stay in the tray for deliberate
selection. Rejected captures and scans with uncertain delivery stay available
under **Scans to review**.

The pending inbox holds up to 250 scans and 1 MiB of JSON data. When either
limit is reached, VaxLink keeps the existing scans and reports that the new scan
was not saved. Storage errors also leave a capture warning. Check pending scans
and the intended chart before rescanning; a warning does not identify which
scan failed. Scanner delivery and persistence are not crash-proof exactly-once
operations.

## Panorama autofill sequence

VaxLink fills Agent and then checks the Lot list for the selected funding
category. It uses an existing choice. Automatic funding can select a sole
match and asks staff when both categories match. When automatic choice is off,
staff choose before the search and can try the other category after a miss.
VaxLink verifies the selected Lot on the current widget. For older saved
rows without a Lot, it verifies the Trade. Panorama supplies dependent product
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

Using a saved dose on the Multiple grid reserves it before assigning one
empty row. VaxLink checks the same row after the Agent event. A verified grid
assignment leaves the dose in the tray for Details. If the row changes
during the attempt, check the original chart before trying the held dose again.

For a counted tray dose, the chart obtains a reservation before it writes to
Panorama. Once the watched product and detail fields stay settled, one
finalization on the current owner asks the background to consume the reservation.
The queue writer matches the token to the chart document in storage, releases
the reservation, and decrements the count or removes the last dose in one
write. If that write fails, the tray reports no verified use. A later repair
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
  stable-tag changes. The PHIZ documentation hub owns publication and styling;
  see the [contributor guide](https://github.com/WDGPH/VaxLink/blob/alpha/CONTRIBUTING.md#documentation)
  for setup and historical release reconciliation.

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
