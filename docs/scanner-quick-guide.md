# Using the scanner

Use the clinic’s designated browser and profile. Open VaxLink and choose the workflow before scanning. VaxLink shows a notice when it detects several Panorama immunization tabs in this profile, including tabs in separate windows. Select the intended chart and keep it visible while VaxLink fills it.

If VaxLink cannot open the scanner, check whether a second VaxLink installation, browser window or other app is using it. Choose **Disconnect** in the copy of VaxLink holding the scanner, or release it in the other app. Check the USB connection and reconnect in the designated profile.

## What the scanner sounds mean

With **Zebra DS8178 live feedback**, VaxLink checks the barcode and available catalogue, then asks the scanner to sound the result.

| Sound                | Meaning                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| One short high beep  | VaxLink identified the product, read a lot number and found no expiry issue in the available dates. |
| Low then high        | The scan needs attention. Check the message in VaxLink for the reason.                              |
| Three long low beeps | A barcode or catalogue expiry date has passed. Check the scan message.                              |

The recognized sound can still require a funding choice. Review the product, lot and expiry and follow the workflow to save your work. With the normal decode beep off, you need a working VaxLink connection to hear a result. Scanner programming, connection and error sounds still operate.

VaxLink shows expiry dates as `YYYY-MM-DD` and uses the earliest available barcode, catalogue or recorded date for expiry status and chart entry. A chart receipt can show differing dates with their sources. If the catalogue lists a revised expiry, open **Catalogue expiry extended** on a saved tray row, or choose **Add** on a pending scan before confirming. The notice distinguishes a revised catalogue date from an approved extension when that information is available. An expired barcode still blocks chart entry. Check the package and follow your clinic’s instructions when dates differ or the expiry is unknown.

**Marked expired** means the saved scan already carries an expiry warning. Chart entry stays blocked even if its recorded date is missing or in the future.

The barcode’s product identifier (GTIN) can identify the product even when the National Vaccine Catalogue lacks the scanned batch. Compare the package with the identified presentation and check the exact lot under the correct Agent and funding category in Panorama. For a recognized passive immunizing agent such as Beyfortus, an unlisted lot is expected. Continue with the usual expiry and Panorama checks. For other identified vaccines, **Draft catalogue report** lets you report a missing batch.

If VaxLink cannot identify a product, it warns you when you scan. Hover over
the amber triangle beside a saved tray item to read its warning. When a draft
is available, select the triangle to open the tray menu at that item's action.
You can also open **⋯** beside the tray heading and find **Report product**,
**Report lot** or **Report Agent mapping** for the affected lot.

If VaxLink cannot identify a scanned package, choose **Contact VaxLink support** on the scan notice or **Report product** in the tray menu. The email draft includes the scanned GTIN and any lot and expiry on the barcode. Copy the product name, strength and presentation, Canadian DIN if available, packaging level and unit count from the label. Attach a clear photo of the label and barcode if possible. Review the email before sending. If the package and lot point to different products, or several presentations remain possible, verify the package before chart entry.

If the catalogue is unavailable, the original barcode stays with the saved scan. Use **Recheck** under **Settings → Workstation → National Vaccine Catalogue**. Check the tray and pending scans in **Recent Scans** before scanning again or pasting the barcode into **Add barcodes**.

If a scan is silent, check the tray and held scans before repeating it. If sounds stop, reconnect the scanner and test the sounds in Scanner setup.

With **Zebra DS8178 long range**, the scanner’s own beep confirms it captured the barcode. VaxLink checks the barcode when it arrives. Select the workflow before docking the scanner in its powered cradle. Review the Inventory or Immunization tray and any held scans after upload. Each scan shows when VaxLink received it. VaxLink leaves any open chart unchanged during upload, and you choose **Use** when ready to enter a dose. The scanner’s storage is finite. Keep it powered until you have uploaded and accounted for its scans.

With **Standard USB CDC**, the scanner controls its own beep.

## Where to check after a scan

Scan notifications appear in the upper right of the Panorama chart, even when the tray is collapsed. In **Settings → Scan notifications**, choose a duration for each level. Changes apply to new notices on this workstation, including charts already open.

| Level    | Examples                                                          | Default         |
| -------- | ----------------------------------------------------------------- | --------------- |
| Routine  | Scan confirmations and additions to the grid                      | 15 seconds      |
| Review   | Unreadable barcodes, lots expiring soon, autofill review and Undo | 45 seconds      |
| Critical | Expired vaccines, blocked entry and uncertain tray dose use       | Until dismissed |

Choose **5 seconds**, **15 seconds**, **45 seconds** or **Until dismissed**. For routine confirmations and review warnings, **Off (0 seconds)** hides new notices at that level. Previously saved durations still apply until you change them.

The countdown beside **×** shows how long a notice will stay open. It runs only while the Panorama page is visible and has focus. Opening VaxLink or switching away pauses it. Return to Panorama to resume, or use **×** to close the notice early. A newer scan message can replace an earlier one at the same level.

![VaxLink scan confirmation for NIMENRIX showing the lot, expiry, tray count and time before the notice closes](images/notification-countdown.png){ width="416" }

Prompts that require a decision or acknowledgement stay open while they apply. Dismissing a dose review leaves the dose reserved. Dismissing the funding choice stops that autofill. A missing catalogue lot warning has no timer. The Inventory mode notice stays hidden until the chart’s page address changes or you leave and return to Inventory mode.

| Where you are working                                 | Where to look after a scan                                                                                                        |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Inventory                                             | Open **Inventory** and check the tray. The same destination applies while the workstation is awake and locked.                    |
| Immunization with a ready single form                 | With automatic entry on, check the fields in the visible chart. Review the agent, lot and other fields before saving in Panorama. |
| Immunization with a ready Multiple Immunizations grid | Check the Immunization tray and the grid row. The tray keeps the dose for the detail step.                                        |
| Immunization while locked                             | After unlock, open the intended form and choose **Review scans taken while locked** when available.                               |

With automatic entry off or no ready form, check the Immunization Tray. If a scan was held after a focus change, delayed response or extension update, open **Recent Scans** and check the pending scans. Check the original chart before using a scan that may have filled fields.

### Review scans after unlock

Eligible live Immunization scans taken while Windows was locked are saved in the tray without a client assignment.
After you unlock, the checklist can appear on another client's chart. Open the
intended Single form or Multiple grid with automatic entry on. Choose **Review
scans taken while locked** and confirm the client's name on the chart. Compare
the vaccines and lots, tick only this client's doses, and choose **Fill selected
doses**. Single takes one dose. Multiple fills the selected doses in scan order
while rows are available. Review and save in Panorama.

Each eligible scan stays on the checklist for 30 minutes from the time it was
scanned. Older doses stay in the Immunization tray for individual **Use**. If
the chart changes during review, open a fresh checklist and check the client
again. With a second Panorama chart tab open, use the tray on the intended
form. If a dose asks you to check the original chart, review that record before
using it again.

### Resume scans on the Multiple grid

With **Add a scan to the Multiple grid** on, leave one supported Panorama tab
open on the ready grid. You can switch to another app or an unrelated Chrome
tab, or minimize Chrome. VaxLink keeps eligible live scanner captures in the
Immunization tray while you are away.

Return to the same grid and confirm the client's name on the chart. VaxLink recognizes the grid and its rows. It cannot verify the client's identity. When VaxLink says scans are
waiting for this grid, choose **Resume** to fill them in scan order. If only two
rows fit, **Resume 2 of 3** leaves one scan in the tray. Choose **Review tray**
to see the saved doses. After Back, Forward or Refresh, or if the form or row
changes, check the original chart and the tray. Choose **Use** for a dose whose
fields still need to be filled.

Restarting Chrome ends the original grid's **Resume** offer. The tray keeps
the saved doses. A dose scanned while Windows was locked can still appear in
a fresh checklist within its own 30-minute window.

VaxLink cannot verify whether Panorama is still signed in. If Panorama asks you
to sign in again or stops responding, reopen the intended chart after signing
in and check what was saved before using a tray dose again. Seeing fields fill
on screen does not confirm that Panorama saved the record.

Check the Agent and Date on each populated row. If VaxLink asks you to check a
row, check it and the Immunization tray before continuing. If you turn Date
autofill off, enter the date in Panorama as needed. VaxLink needs a complete
date to carry a grid assignment into **Enter Details**. You can also turn
**Autofill vaccine details after Enter Details** off to enter details yourself.

If Panorama selects a different lot while entering multiple immunizations,
compare it with the scanned lot. When Panorama offers the scanned Lot,
**Clear Lot and retry** clears the conflicting selection and tries the same
dose again. When the scanned Lot is missing, choose **Delete** in the notice
to skip that immunization using Panorama’s Delete action. If the notice directs
you to Panorama, use the form’s **Delete** button. VaxLink can still
carry the next dose when the Agent, date and lot verify the assignment. Use
**Check original chart** if VaxLink needs you to verify whether it wrote to the
form.

The Inventory tray shows captured lots and recent scans.

![Inventory with 10 doses of GARDASIL 9 and five of NIMENRIX. Recent Scans lists the lots and expiry dates.](images/inventory-tray.png){ width="440" }

## Choose the product barcode

Look beside the printed lot and expiry for the product barcode, often a small square GS1 DataMatrix. Another square code on the package may open a website. Scan only product labels. Check the product, formulation, lot and expiry shown in Inventory against the unit you will use.

A retail or packaging barcode may omit the lot. If VaxLink says the barcode
has no lot number, scan the 2D package barcode that includes it. Look on the
vaccine vial, prefilled syringe or carton. You can also verify the lot on the
label and enter it in Panorama.

If the unit label is hard to scan and your clinic allows a carton scan, keep the carton with its contents and compare the printed details on both. Enter the quantity separately. Scanning one carton cannot tell you how many doses remain.

## The scanner beeped but nothing appeared

**Scan saved to the Immunization tray** means the scan was saved and the chart was left unchanged. Look in Panorama or in the popup, which shows the receipt and time while its row remains in the tray. Chrome may show a quiet desktop notification when it cannot deliver the notice to the active chart and desktop notifications are allowed. When the intended empty form is ready, choose **Use** beside the dose.

1. Open VaxLink on the workstation where you scanned. Check the tray for the selected workflow and look in **Recent Scans** for pending scans.
2. If a scan may have filled a chart, check its fields and saved record in Panorama first. Choose **Immunization** or **Inventory**, then choose **Add** on the pending scan and confirm **Add to tray**. When several scans are pending, you can select and add them together. Immunization requires a readable lot. Inventory accepts a readable lot or a barcode containing only a valid GS1 product identifier (GTIN). Expired vaccines added to Immunization are for reference only.
3. Choose **Export CSV** from a scan’s **⋯** menu or select several pending scans and export them together. The CSV includes the raw barcode. The row’s menu also has **Copy barcode**, **Show full barcode** and **Discard scan**. Use **Clear pending** when you want to remove all pending scans.
4. Open **Settings → Workstation → Scanner**. Check the connection message and any last known capture time. A beep alone cannot confirm the workstation received the barcode. If the connection was interrupted, compare the expected doses with the scans you can account for.
5. If the chart shows **Scan unconfirmed** or a save failed, check the chart and **Recent Scans** before rescanning. Use **×** on the warning after accounting for the scan. If a chart needs refreshing after a VaxLink update, check unsaved work first.

## The scan appeared, but chart entry is incomplete

| What staff see                                                    | What to check next                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Barcode is captured, but the lot or product is incomplete         | Compare the label with the decoded fields. Check for a catalogue warning in Settings. An unavailable catalogue cannot confirm a missing lot.                                                                                                                                                   |
| A working catalogue reports the lot missing                       | Check the product and lot on the package. If VaxLink cannot identify the Agent, complete the entry manually in Panorama. Choose **Draft catalogue report** to review the details before sending.                                                                                               |
| **Lot is listed. Select it in Panorama and check the selection.** | Check the choices under the correct Agent and funding category. Select the exact lot if you can verify it. Follow local procedure if the choice remains uncertain.                                                                                                                             |
| The catalogue finds the lot, but Panorama does not                | Check Agent, formulation and funding. Training can have a limited lot list. For a production miss, contact the local Panorama Resolution Coordinator. In Multiple Immunizations, staff may need to delete the unfinished entry to complete the other entries. Check which entry is open first. |
| Only some chart fields filled                                     | Use the notice to find the field that needs attention. Finish the open form and save it in Panorama. If a tray dose needs review, check the saved record before reusing the dose.                                                                                                              |

If VaxLink identifies the vaccine but has no supported Agent mapping, verify the vaccine and formulation in Panorama. Choose **Draft email to VaxLink support** under **Recent Scans** or choose **Report Agent mapping** for the affected lot in the Immunization tray menu to review a message to `innovation@wdgpublichealth.ca`.

When a lot appears in both funding categories, staff choose the category. A match in one category can guide the search. Staff still determine eligibility under the program’s rules.

**Lot listed more than once** means Panorama offered entries with the same
label, including any expiry shown, under the same funding category.
VaxLink selects the first matching entry when the Lot field is blank and
keeps an existing matching selection. Check the selected lot, expiry and
funding in Panorama before saving. The warning appears even when optional
review notices are off.

On Single Immunization, **Autofill complete** confirms the fields VaxLink checked. Review and save the record in Panorama.

## Copy or add barcodes

In either tray or **Recent Scans**, open **⋯** beside the scan and choose
**Copy barcode**. This copies the original text without adding or using a dose.
Some older rows show **Original barcode unavailable**.

Choose **Add barcodes** beside the tray heading. Paste one barcode per line or
separate them with commas. When you copy a barcode from the popup and paste
it into an empty entry, VaxLink keeps commas inside its lot. If the popup
asks how to paste a saved barcode, choose **Paste as one barcode** to keep
the lot together or **Paste as list** to split the entries.
When typing a barcode that contains a comma, put double quotes around it.
A partial save keeps the successful entries in order and leaves
the failed entries in the box with their error messages. Correct those entries
before trying again. If VaxLink could not confirm the save, check the tray
before retrying. Immunization requires a readable lot.

## Use a saved dose

Choose **Use** for the vaccine you want. In the Multiple Immunizations grid,
VaxLink fills one row and keeps the dose in the tray. If the dose expires today or
within 30 days, the upper-right notification names the lot and grid row. Select **Enter Details**
yourself. With **Autofill vaccine details after Enter Details** on, VaxLink can bring
the same dose to the matching step. Choose the dose again if the row changed
or you switched away.

To reuse a medical directive, turn on **Settings → Autofill → Immunization notes**, choose **Edit note** and save the text. During autofill, VaxLink writes it into an empty **Comments** field. Panorama carries the grid comment into each immunization. If you use **Add** to open ten more grid rows, check **Comments** before choosing **Enter Details** because Panorama refreshes that section.

If the same Agent appears more than once, choose the **Keep row** button for the row you intend to enter. When the choices share a Lot, it appears above the row buttons. Otherwise, each button shows its Lot. VaxLink keeps the chosen row and date. The tray shows **Removing…** on the other listed scans until each removal is confirmed. **Undo** applies to the previous single removal. You can also recover removed scans from **Recent Scans**. For intentional repeats, choose **Keep all rows**. VaxLink shows **Using scan order** when it carries those doses in order.

Choose **Delete** in Panorama to skip a detail. If VaxLink can confirm the
exact single-use scan was unused, it removes that scan from the tray. Choose
**Undo** on the chart or select the destination workflow and choose
**Add** on the matching row in **Recent Scans**, then confirm **Restore**.
If VaxLink needs staff to check the dose, it stays in the tray.

The chart tray also has a **Use** button beside each available vaccine.
An assigned dose stays reserved while the chart is using it. A vial with
additional available doses can still be used.

If you confirm **Reset Form** after VaxLink deducted a dose from that entry,
choose **Add back to tray** to return one dose to the Immunization tray.
You can choose **Use** later when the chart is ready. If Panorama resets the
same verified Multiple Immunizations entry, VaxLink keeps the untouched grid
rows ready for the later details. A reset before deduction
releases an unused reservation. If VaxLink had started a chart write and could
not verify it, the dose stays reserved for review.

Changing **Holding Point Location** refreshes Panorama’s lot list. If the same
lot and funding are available, VaxLink can reselect the lot. If Panorama clears
the field and the refreshed list excludes the scanned lot, VaxLink shows a
notice. **Add back to tray** appears when VaxLink previously deducted that dose.

![VaxLink floating tray with a Use button beside each of two available vaccine lots](images/chart-tray.png){ width="292" }

Select rows to move them between trays. Drag a reorder handle or use its Up
and Down arrow keys to change the order. To add a recent lot from a tray scan
or verified chart fill, open **Recent Scans**. Find the vaccine, lot and
expiry in the table, choose **Add**, then confirm **Add**. VaxLink
checks whether the selected tray already contains that lot.

## A tray dose is already in use

A reserved dose shows **Reserved on chart**. Finish it on the original chart.
For Multiple Immunizations, finish **Enter Details** or remove the dose
assignment from the Multiple grid.

For a dose awaiting review, choose **Check original chart** in the popup or
chart tray. **Clear tray** can also open the question. Check the saved record
on the original chart for the vaccine and lot shown. Choose **Yes, remove one
from tray** if the record includes that dose, or **No, keep in tray** if it
does not. Closing the question leaves the dose reserved. Each answer applies
to that dose only.

To empty the remaining tray, choose **Clear tray**, then **Confirm clear**.
Fields already filled in Panorama stay as they are. If the tray changes during
confirmation, review the updated tray and start again.

![Immunization tray showing Reserved on chart for GARDASIL 9 and Check original chart for NIMENRIX](images/immunization-tray.png){ width="440" }

## Download troubleshooting details

Under **Settings → Workstation**, turn on **Record troubleshooting details**.
The download and support controls appear while recording is on. Choose
**Download** before turning recording off. In production and development,
download before closing the browser. Packaged Alpha keeps the log across
restarts. If it contains earlier events, `debug_session_started` marks when
VaxLink first observed a new session. The browser could have closed earlier,
or VaxLink could have reloaded or updated.

For a Multiple Immunizations issue, leave the tray as you found it until you
download the file. It includes the saved tray at download, recent removals, HUD
counts and which grid row you chose to keep. A clear prompt records that
someone asked to clear the tray. The tray change records whether VaxLink
actually removed the scans.

For scanner problems, check the scan outcome, barcode result and any
catalogue lookup in the same operation. The outcome can show whether VaxLink
saved the scan to the tray, added it to the grid or is waiting to verify a fill.
The lookup can show which product the GTIN identified, whether the batch
matched and which catalogue version supplied the evidence. The download can
include a vaccine barcode, GTIN, lot and barcode expiry. An unreadable scan
can show where parsing failed and how much text the scanner sent.

Share it only through your clinic’s approved support process. Local Activity
shows all 18 usage metrics in one grouped table and remains available after
Debug is cleared.

Choose **Request Support** to download the current Debug log and open a message
to `innovation@wdgpublichealth.ca`. Review the JSON file and attach it from
Downloads before sending. Select **Open email again** if the mail app stays
closed. **Report an autofill issue** opens the support page in another tab.
Choose **Request Support** there for a message about the issue.

For support, start with the software version, scanner model, training or production environment, package type, printed lot, catalogue status and exact message. Use a sample record for screenshots. Review any barcode, email recipients and Debug download before sharing through an approved private channel. [Privacy assessment guide](privacy-assessment.md)

![Local Activity with example workstation totals for scanning, charting, funding and tray use](images/local-activity.png){ width="440" }

## Reset workstation items

Open **Settings → Workstation → Reset**. Check the items to reset or use
**Select all**, then choose **Reset** to confirm.
**Local Activity counts** clears usage totals.
**Debug log** clears recorded events and keeps your recording preference.
**HUD position** returns the chart tray to its default position.
**Recent Scans** clears held scans, reusable lots and the history of removed
doses. **Empty both trays** clears Immunization and Inventory rows and their
add-back actions. If a dose is reserved, review it on the
original chart before clearing the trays. **Forget saved scanners** stops the
reader and removes VaxLink’s saved scanner setup and Chrome serial permissions.

## Move, test or replace the scanner

Choose **Disconnect** before moving the USB plug. Wait for the reader to stop. Moving a cable, hub or dock breaks its open connection. After reconnecting, check Settings. The browser may ask you to choose the scanner again.

In **Settings → Workstation → Scanner**, choose **Set up** to pair a device or **Change scanner** to replace the saved device. New setups start with **Zebra DS8178 Live feedback**. Choose **Connect scanner**, select the device and scan a sample. Once the sample arrives, choose **Use this scanner** to start normal capture. Closing setup first restores your previous capture setting. For Standard USB CDC or Long range, open **Other scanner modes**. Existing workstations open on their saved mode.

In **Settings → Workstation → Scanner**, choose **Test scanner** and scan a sample. Samples stay out of trays and charts. In Live feedback, test the three sounds after the scanner replies or delivers a sample in SSI packet format. Choose **Finish test** to restore the previous capture setting. If two identical scanners are connected, unplug the extra one and choose again. For a cordless unit, test the handheld with its intended cradle. See [DS8178 pairing instructions and setup barcodes](workstation-setup.md#program-the-zebra-ds8178).

If pairing is stuck, open **Workstation → Reset**, check only **Forget saved
scanners**, and choose **Reset**. This keeps your trays and Recent Scans.
Choose **Scanner → Set up** to pair again. If Chrome reports that a permission
remains, remove VaxLink’s scanner permission in Chrome’s **Serial ports** settings.
