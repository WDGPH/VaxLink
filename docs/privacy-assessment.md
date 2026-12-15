# Privacy assessment guide

Use the [privacy impact assessment (PIA) checklist](#decisions-to-record-in-your-local-pia) to record what your health unit plans to use and who will approve it. Check the version and channel installed on each browser profile. A station used only for Inventory still has access to supported Panorama pages.

Start with [what a scan can change](#follow-one-scan), [what stays on the workstation](#what-stays-on-the-workstation) and [what staff can share](#when-can-a-copy-leave-the-profile). **VaxLink Alpha records [troubleshooting details](#what-debug-adds) by default and keeps them across browser restarts.**

## What a clinic installs and uses

VaxLink is a Chrome extension. Staff choose **Inventory** to count stock or **Immunization** to enter a dose in an open Panorama chart. They can scan or type a barcode. In Long range mode, a cordless scanner can hold barcodes until staff dock it. Include the scanner in your equipment handover and disposal plans.

Chrome updates the installed Store listing, either **VaxLink Alpha** for testing or **VaxLink** for production. For manual installations, IT [verifies and installs each approved release](RELEASING.md#installation-and-updates). A GitHub release and a Store update can reach staff at different times.

A connected scanner can still capture barcodes when the popup is closed or the screen is locked if the workstation stays awake. **After unlock, VaxLink can fill the original form if the visible Client ID and form still match.** The comparison happens in memory in the chart tab. VaxLink does not send the ID to the extension worker or save it in storage, logs or the tray. A matching chart cannot establish who a scanned dose is for. Staff must check the client and doses before saving. The [review checklist](scanner-quick-guide.md#review-scans-after-unlock) can include scans from other clients in the last 30 minutes.

## Follow one scan

![VaxLink looks up barcodes locally. It can read and fill the open Panorama form. Staff review and save the record and choose whether to make copies.](images/privacy-data-flow.svg)

| From → to                         | What moves and why                                                                                                                                                                                                                                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Product label → clinic browser    | The scanner sends the barcode text. Staff can also enter it by hand. VaxLink reads the product identifier (GTIN), lot, expiry and serial number when present. It can keep the original input, including a label scanned by mistake.                                                                                       |
| Public catalogue → clinic browser | VaxLink downloads the National Vaccine Catalogue from `https://nvc-cnv.canada.ca/fhir/v2/Bundle/NVC`. The Public Health Agency of Canada receives network details such as the clinic’s IP address. VaxLink looks up scans on the workstation. The request contains no barcode or client details.                          |
| Browser → Inventory tray          | On an inventory station, product details stay in the browser profile for staff to review, count or export. An inventory scan does not enter a chart.                                                                                                                                                                      |
| Browser ↔ open Panorama chart     | In the Immunization workflow, VaxLink reads the available product and funding choices and checks the selected vaccine and lot. Settings also control date, time, reason, consent and comments. These values are linked to the client whose chart is open. Panorama can communicate with its own servers as fields change. |
| Reviewed chart → Panorama record  | Staff check the client, product, lot and clinical details, then save in Panorama. A tray count can decrease as soon as a fill is verified. Only the clinical record can confirm what was saved.                                                                                                                           |

VaxLink uses the staff member’s signed-in session and can read information visible on supported immunization pages. Both packaged channels can fill training and production charts. VaxLink checks the form and page address. During locked scan recovery it also checks the visible Client ID when available. Trays and activity records have no dedicated fields for client names, birth dates, health numbers or chart numbers.

A vaccine lot alone usually tells you little about a person. A rare product, scan time and workstation label together may identify a client or staff member when compared with appointments or shift records. A patient label scanned by mistake could identify someone directly.

### Which pages can VaxLink access?

Chrome lets VaxLink read tab addresses on three Ontario Panorama sites. Check which ones your health unit uses.

- `www.panorama.prod.ehealthontario.ca`
- `panorama.prod.ehealthontario.ca`
- `trpanoramadhir.prod.ehealthontario.ca`

VaxLink checks these addresses to count open immunization pages across windows. It keeps matching tab IDs and a change counter for the browser session. The code that reads and fills forms runs only on pages under `/phsdsm/ImmsWeb/pages/recordImms/` and `/ImmsWeb/pages/recordImms/`.

When a scan goes only to the Immunization tray, VaxLink can show a notice on the active chart and in the extension popup. VaxLink does not request permission to display desktop notifications.

## How much chart entry can be automated?

Under **Settings → Autofill**, immunization notes start off in a fresh profile. The other switches below start on. Saved choices take precedence. Older profiles may inherit a combined date/time or reason/consent preference. Staff can still choose **Use** on a tray item when automatic scan entry is off.

| Switch                                                          | What the clinic is authorizing                                                                                                                                                                                  |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fill an open single form from a scan                            | A scan can start filling the ready single form. Turn off for staff to choose the dose from the tray.                                                                                                            |
| Add a scan to the Multiple grid                                 | A scan can fill a row when staff are entering several immunizations. Turn off for staff to start each row themselves.                                                                                           |
| Autofill vaccine details after Enter Details                    | After staff open the details, VaxLink can continue with the reserved dose on its matching step. Turn off to require a separate staff choice.                                                                    |
| Deduct doses from the Immunization tray after verified autofill | Reduces the tray count when VaxLink confirms the fill on screen. Staff still have to save the record in Panorama.                                                                                               |
| Choose funding automatically when one category matches          | If a category has already been selected, VaxLink respects it. Otherwise it can choose the sole matching category or ask when both match. Turn off to have it ask before searching. Staff determine eligibility. |
| Administration date                                             | Fills an empty date with the local date when entry starts.                                                                                                                                                      |
| Administration time                                             | Fills an empty time with the local time when entry starts, even for a dose scanned earlier.                                                                                                                     |
| Reason for Immunization                                         | Fills an empty reason with **Routine** where available.                                                                                                                                                         |
| Consent for Service                                             | Can select **Consent obtained**. The clinician still needs to confirm consent for each client.                                                                                                                  |
| Immunization notes                                              | **Edit note** saves reusable text on this profile. It can fill blank Comments fields for many clients. Use only shared wording such as a medical directive. Leave out client details.                           |

A test scan during Live feedback setup is optional. VaxLink keeps samples from setup and **Settings → Workstation → Scanner → Test scanner** out of charts and trays. Use only sample product barcodes for testing.

## What stays on the workstation?

Local records are kept in the browser profile. VaxLink adds no encryption of its own to these stores. People with access to a shared profile, a copied profile or its backups may gain access to the information there.

| Record                           | What it contains                                                                                                                                                                                                                         | When it clears                                                                                                                                                     |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Immunization and Inventory trays | Original barcode, product name and identifier, lot, expiry, optional serial, scan time, quantity and lookup result. A reserved dose also carries information tying it to a browser tab and form.                                         | Rows stay until used, removed or cleared. There is no age-based expiry for tray records.                                                                           |
| Dose recovery                    | Details of a dose deducted from the Immunization tray, including product and lot, without the original barcode text. VaxLink keeps one recovery entry per tab, up to 50.                                                                 | Entries clear when the tab closes, Chrome restarts or staff reset both trays.                                                                                      |
| Pending scans in Recent Scans    | Original scanner input, capture time, device, intended destination and any available vaccine details.                                                                                                                                    | Kept until verified, moved or cleared. At 250 scans or 1 MiB, new captures can fail to save.                                                                       |
| Removed doses in Recent Scans    | Up to 20 unused single-use scans removed from Multiple Immunizations, including the original scan details.                                                                                                                               | Kept across restarts until restored, replaced by newer removals or cleared with **Recent Scans**.                                                                  |
| Settings and scanner status      | Saved note text, preferences, device and connection details, last capture, lock and unlock times, and tab or window references for recovery. The profile also holds a copy of the public catalogue.                                      | Pairing, preferences, note text and the catalogue persist across sessions.                                                                                         |
| Local Activity                   | Daily workflow and product counts, manufacturer categories, a device identifier and optional workstation label. Exports also give the times of first use, last activity and export.                                                      | Kept across sessions until reset. Counts have no automatic age cutoff.                                                                                             |
| Reusable lots in Recent Scans    | Up to 20 product, lot and expiry combinations from eligible tray scans or verified chart fills. A matching original barcode can be saved with the entry, including any serial embedded in that text. No separate serial field is stored. | Cleared on browser restart or when staff reset Recent Scans.                                                                                                       |
| Debug                            | Troubleshooting events can include funding choices, field checks, catalogue results, product codes, lots, expiry dates and recognized barcodes with serial numbers.                                                                      | Alpha keeps events across restarts. Production and development clear them on restart. Turning recording off or resetting the Debug log clears them in every build. |

## Activity, telemetry and troubleshooting

**Local Activity** counts daily use in both channels, even when troubleshooting is off. Staff cannot disable these counts. VaxLink does not automatically send them to the project team.

**Settings → Workstation → Reset** lets staff [clear selected records](scanner-quick-guide.md#reset-workstation-items). Emptying the trays leaves Recent Scans intact. Even **Select all** keeps the workstation identifier and label, recording preference and saved note text. To remove a note, open **Autofill → Immunization notes → Edit note**, erase the text and save. Turning notes off alone keeps the text.

[Upgrading an existing installation from 1.x to 2.0](workstation-setup.md#upgrading-from-1x-to-20) clears its local data and preferences. A separate installation or browser profile can still hold earlier records.

### What staff see in Local Activity

The popup lists all 18 metrics in one grouped table and compares **Today**
and **All time** on this installation.

| Group             | What the numbers mean                                                                                                                                       |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scanning          | **Scans** adds scanner captures and successfully parsed manual popup entries. **Expiry notices shown** counts warnings displayed.                           |
| Charting          | Counts verified fills, doses used from the tray, grid attempts and results, manual use after a failed check, and resumed or interrupted batches.            |
| Funding           | Counts prompts shown, choices made and searches with no match. The percentages for one or both categories use only searches that found a matching category. |
| Trays and exports | Counts additions to the Immunization tray and Inventory exports. An export can contain several rows.                                                        |

### What the activity export includes

The downloaded JSON file contains all retained days, the number of days with activity and combined totals. Its date range is independent of which column staff were reading. A generated device ID, any saved workstation label and first-use, last-event and export times can connect several exports to one station.

| Daily output            | Details in the file                                                                                                                                                                                                                      |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Use and input           | Number of recorded events, popup openings, workflow selections and counts by source of activity. The single, multiple and inventory groups include scanner captures, popup entries, tray saves and uses, and successful or failed fills. |
| Barcode and catalogue   | Successful and failed barcode reads, missing lots, successful and failed lookups, and results of automatic and manual catalogue refreshes.                                                                                               |
| Chart entry and funding | Fill attempts and outcomes, fills from a tray, grid and batch activity, funding prompts and choices, and how often one, both or neither funding category matched.                                                                        |
| Tray and Inventory use  | Immunization tray additions, uses and clears, Inventory additions and clears, largest recorded size of each tray, number of Inventory exports and rows exported.                                                                         |
| Product and expiry      | Counts by vaccine label and manufacturer, each limited to 12 labels per day. Counts for expired, expiring soon, valid or unknown expiry and notices shown.                                                                               |

Counts describe recorded operations. One scan can contribute to several counts. A small count for an unusual product may be recognizable even without a client name. Review the daily detail and workstation identifiers before sharing this file.

### What Debug adds

Under **Settings → Workstation**, **Record troubleshooting details** starts on in packaged Alpha and off in production and development. A saved choice overrides the channel default. The log keeps up to 3,000 events or 1 MiB, whichever comes first. The oldest events drop off as it fills.

Events can show when staff locked or unlocked a workstation, where a scan went, catalogue matches, funding and grid choices, and which fields VaxLink checked. A recognized barcode can include a lot and serial number. Even an unreadable scan can leave a product code, input length and reason for failure.

**Download** saves these details in a JSON file with the extension version, build, selected workflow and autofill switches. The settings show whether notes are enabled and omit the note text. The file can include dose counts and review status for up to 250 Immunization tray rows. Scan references can link events to those rows and to up to 20 recently removed doses.

Review downloaded files and browser console captures before sharing. Console warnings can include field details, such as a date that VaxLink could not read.

### Choosing settings for pilot and production

In a training pilot, use fictional charts and sample products. If the team needs to explain a failed fill, Debug can show the sequence. Agree who may inspect it, when to download it and when to clear it. A pilot that uses real client records needs the same decisions about identifiable data as other clinical use.

For routine production use, a clinic can leave Debug off and enable it for an approved support case. A clinic that wants staff to initiate each fill can disable the three automatic entry switches. A clinic documenting historical doses can disable date and time defaults. Review reason and consent separately with the clinical lead. Record which choices apply on each profile and who checks them after updates.

## When can a copy leave the profile?

VaxLink has no central scan or activity reporting service. Resetting VaxLink leaves copies saved elsewhere intact.

- **Open a product monograph.** VaxLink requests a catalogue page using the product’s public trade name code. It checks the drug identification number (DIN) locally and can open the matching Health Canada page. These requests can reveal which product staff looked up. VaxLink sends no client details, lot or serial number with them.
- **Print barcode stickers.** Printed sheets and saved PDFs can include a product name, product code, lot and expiry date. Include print queues and spare labels in your disposal plan.
- **Copy a barcode.** Staff can copy the saved text, including any serial number, from either tray or Recent Scans to the workstation clipboard.
- **Download a file.** Inventory and selected held scans use the same spreadsheet format (CSV). Rows can include the original barcode, scan time, product and manufacturer, drug identifiers, lot, serial number, route, dose, strength, quantities, expiry dates and lookup errors. [Local Activity](#what-the-activity-export-includes) and [Debug](#what-debug-adds) have separate downloads.

### Who receives support requests?

Review draft recipients, signatures and attachments before sending. An email service may already have saved a draft. Staff can change recipients. VaxLink never sends the email automatically.

- **Request Support.** VaxLink downloads the Debug file and opens a draft to `innovation@wdgpublichealth.ca`. Staff review and attach the file themselves through their approved support process.
- **Report an unidentified product.** The draft to `innovation@wdgpublichealth.ca` can include the scanned product code, lot, expiry and catalogue version. Check that any package photo shows no client information.
- **Report a lot missing from the catalogue.** The draft goes to VaxLink support at `innovation@wdgpublichealth.ca` only. It can include the product, GTIN, DIN, lot, barcode expiry and catalogue version. Support can share verified product and lot details separately with the catalogue team, without forwarding the original report or staff details.
- **Report a lot missing from production Panorama.** When the catalogue recognizes the lot, staff can open a draft and choose their local Panorama Resolution Coordinator as recipient. This draft copies `innovation@wdgpublichealth.ca` by default. It can also include manufacturer, drug identification number and funding search details. Training shows an explanation for this situation.
- **Report a product with no matching Panorama Agent.** The draft to `innovation@wdgpublichealth.ca` can include product codes, lot, DIN, GTIN, catalogue and extension versions, channel and any correction used to identify the product.

## Decisions to record in your local PIA

| Decision                 | What to document                                                                                                                                                                                                                                                                  |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Purpose and authority    | Which programs will use Inventory, chart entry, Activity or Debug? Who is accountable? Identify applicable law, professional recordkeeping standards, permitted uses, and any notice or consent obligations.                                                                      |
| Access and safeguards    | Name the roles allowed to open charts, view trays, download files and receive support material. Check actual account access, disk encryption, screen locking, profile backups and download locations on the proposed stations. Include who can use a shared station after unlock. |
| Clinical accuracy        | Agree which defaults staff may use and how they check them. Autofill uses the time filling starts. Staff must verify the actual administration time and that consent was obtained, especially for historical entries. Record how staff correct a saved chart.                     |
| Disclosure and retention | Decide whether each export and default email recipient is appropriate. Set a retention period and disposal owner for trays, held scans, counts, downloads, backups and mail. Include older browser profiles when replacing a workstation.                                         |
| Requests and incidents   | Identify who handles access or correction requests, a lost device, a patient label scanned by mistake, or a file sent to the wrong recipient. Record how staff report the event and account for copies.                                                                           |
| Approval and review      | Keep the assessed version, workstation check results, remaining risks, responsible owners and approval in your local assessment. Revisit it when chart access, stored fields, recipients or clinic use changes.                                                                   |

Your privacy lead can identify the rules that apply in your jurisdiction. The Office of the Privacy Commissioner of Canada’s [fair information principles](https://www.priv.gc.ca/en/privacy-topics/privacy-laws-in-canada/the-personal-information-protection-and-electronic-documents-act-pipeda/p_principle/) can help guide the discussion.

Ask IT to [verify the package](RELEASING.md#installation-and-updates), [check the workstation with sample data](scanner-acceptance.md) and document the results. See [Architecture](architecture.md) for technical details and [Security reporting](security.md) to report a vulnerability privately.

For a source review, choose the [release tag](https://github.com/WDGPH/VaxLink/releases) that matches the installed package. In `apps/extension/`, check `manifest.json` for access, `shared/workflow.js` for defaults, `worker/clear-activity.js` for resets and `worker/analytics/reports.js` and `worker/debug.js` for exports.
