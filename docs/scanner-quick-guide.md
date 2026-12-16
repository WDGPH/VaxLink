# Charting and inventory

Use your clinic’s browser profile. Open VaxLink from the toolbar and choose **Immunization** to chart a dose or **[Inventory](#count-and-export-inventory)** to count stock. Each has its own tray of saved scans.

## Record an immunization

1. Check the client’s name in Panorama. Open a **Provider Recorded** or **Non-Provider Recorded** single form, or the **Multiple Immunizations** grid. For automatic entry, keep only one Panorama immunization tab open across all windows in this profile.
2. Keep the form visible and [scan the product barcode](#choose-the-product-barcode). To [enter a barcode by hand](#copy-or-add-barcodes), choose **Continue without scanner** if prompted.
3. Check the form. If the dose went only to the tray, confirm the client and choose **Use** beside the dose. For several vaccines, check each row and choose **Enter Details**.
4. Compare the vaccine, lot and expiry with the package. Check the actual administration date and time, reason, consent and any comments. **Save the record in Panorama.**

A beep, a lower tray count or **Autofill complete** cannot confirm that Panorama saved the record.

[Review scans after unlocking](#review-scans-after-unlock) · [Find a missing scan](#the-scanner-beeped-but-nothing-appeared) · [Check an incomplete entry](#the-scan-appeared-but-chart-entry-is-incomplete) · [Test your scanner](#move-test-or-replace-the-scanner)

## Choose what VaxLink fills in

Open **Settings → Autofill**. Check the choices for this browser profile against your clinic’s procedures.

- **Charting later today?** Leave **Administration date** on and turn **Administration time** off. Enter the time you gave the vaccine. With both on, VaxLink uses the date and time when it fills the form.
- **Recording consent yourself?** Turn off **Consent for Service**. You can still have VaxLink fill in **Routine** as the reason for immunization.
- **Want to check each scan first?** Turn off automatic entry for the single form, the Multiple grid or both. Check the client and the dose, then choose **Use** in the Immunization tray.

VaxLink keeps the funding category you’ve selected. If neither is selected and both list the lot, it asks you to choose.

## What the scanner sounds mean

With **Zebra DS8178 live feedback**, VaxLink checks the barcode and available catalogue, then asks the scanner to sound the result.

| Sound                    | Meaning                                                                                                                           |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| One short high beep      | VaxLink recognized the product and found no expiry issue in the available dates. Inventory can recognize a product without a lot. |
| Long high, then long low | The scan needs attention. Check the message in VaxLink for the reason.                                                            |
| Three long low beeps     | A barcode or catalogue expiry date has passed. Check the scan message.                                                            |

Even after one short high beep, you may need to choose funding. If you hear nothing, [check for the scan before repeating it](#the-scanner-beeped-but-nothing-appeared). Live feedback needs a working connection to sound the result. The scanner can still make its own setup and error sounds.

With **Zebra DS8178 long range**, the beep confirms the scanner captured the barcode. Choose the workflow before docking the scanner in its powered cradle. Keep it powered until you account for each scan in the tray or **Recent Scans**. The scanner has limited storage. VaxLink shows the time each scan arrived and leaves the chart unchanged during upload. Choose **Use** when you are ready to enter a dose.

With **Standard USB CDC**, the scanner controls its own beep.

## Check expiry dates

VaxLink shows dates as year-month-day (for example, 2028-04-30). Scan times use the workstation’s local time. If dates differ, the message can show where each date came from. VaxLink uses the earliest date on the barcode, in the catalogue or saved with the scan.

Open **Catalogue expiry extended** on a saved row or choose **Add** on a pending scan to review a revised date before confirming. The notice shows whether an extension was approved when that information is available. An expired barcode still blocks autofill. Check the package and follow your clinic’s instructions if dates differ or are missing.

**Marked expired** means a saved expiry warning still blocks autofill, even if the date is missing or in the future.

## Check an unfamiliar product or lot

When available, select the book icon beside the vaccine in either tray to open the Health Canada product monograph in a new tab.

VaxLink can recognize the product code (GTIN) even if the National Vaccine Catalogue has no record of the lot. This is expected for passive immunizing agents such as Beyfortus. Check the product, formulation and expiry on the package. Confirm the exact lot under the correct Agent and funding category in Panorama.

Verify the label before charting if VaxLink cannot identify a product or finds several possible matches. Do the same if the package and lot point to different products.

Choose **Contact VaxLink support** on the scan notice. For a saved scan, open **⋯** beside the vaccine or select its warning triangle. Choose **Report product** or **Report lot** to prepare a draft for that scan. Review the draft before sending it to `innovation@wdgpublichealth.ca`. VaxLink support can review missing barcodes and lots for the next catalogue overlay.

For an unidentified product, add the name, strength, formulation, Canadian DIN if available, package type and unit count. If possible, attach a clear photo of just the product label and barcode. Exclude patient information.

**VaxLink reviewed this lot** means the barcode and lot match a local review. The National Vaccine Catalogue has no record of the lot. Check the expiry on the package and confirm the lot in Panorama. You do not need to report the same lot again.

If the catalogue is unavailable, choose **Settings → Workstation → National Vaccine Catalogue → Recheck**. The original barcode stays with the saved scan. Check the tray and **Recent Scans** before scanning again.

## Where to check after a scan

The message **Scan saved to the Immunization tray** means the chart stayed unchanged. If you scanned while another tab was active, open VaxLink from the toolbar to check the tray. The popup can show the latest notice and time for this browser session. Check the tray itself if the notice has disappeared or review notices are off.

### Adjust scan notifications

Scan notifications appear in the upper right of the Panorama chart, even when the tray is collapsed. In **Settings → Scan notifications**, choose a duration for each level. Changes apply to new notices on this workstation, including charts already open.

| Level    | Examples                                                          | Default         |
| -------- | ----------------------------------------------------------------- | --------------- |
| Routine  | Scan confirmations and additions to the grid                      | 15 seconds      |
| Review   | Unreadable barcodes, lots expiring soon, autofill review and Undo | 45 seconds      |
| Critical | Expired vaccines, blocked entry and uncertain tray dose use       | Until dismissed |

Choose **5 seconds**, **15 seconds**, **45 seconds** or **Until dismissed**. You can also turn off Routine or Review notices.

The countdown beside **×** shows how long a notice will stay open. It runs only while the Panorama page is visible and has focus. Opening VaxLink or switching away pauses it. Return to Panorama to resume, or use **×** to close the notice early. A newer scan message can replace an earlier one at the same level.

![The NIMENRIX notice closes in 15 seconds and reminds you to review and save in Panorama.](images/notification-countdown.png){ width="416" }

Prompts that need a decision stay open while they apply. Dismissing a dose review leaves the dose reserved. Dismissing a funding choice stops that autofill. A missing catalogue lot warning has no timer. The Inventory mode notice stays hidden until the page address changes or you leave and return to Inventory.

### Find your scan

| Where you are working                                 | Where to look after a scan                                                                                                        |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Inventory                                             | Open **Inventory** and check the tray. The same destination applies while the workstation is awake and locked.                    |
| Immunization with a ready single form                 | With automatic entry on, check the fields in the visible chart. Review the agent, lot and other fields before saving in Panorama. |
| Immunization with a ready Multiple Immunizations grid | Check the Immunization tray and the grid row. The tray keeps the dose for the detail step.                                        |
| Immunization while locked                             | Return to the same client and form. If prompted, choose **Review scans taken while locked**.                                      |

With automatic entry off or no ready form, check the Immunization Tray. If a scan was held after a focus change, delayed response or extension update, open **Recent Scans** and check the pending scans. Check the original chart before using a scan that may have filled fields.

### Review scans after unlock

With automatic entry on, VaxLink can fill the original form after unlock when the visible Panorama Client ID and form still match. Single takes one scan. Multiple needs enough empty rows for the entire batch. Check the client and each dose before saving. A barcode cannot tell VaxLink who should receive the dose.

If prompted, open the intended chart and choose **Review scans taken while locked**. Confirm the client, tick their doses and choose **Fill selected doses**. Multiple fills in scan order. The checklist can include scans from other clients in the last 30 minutes.

Choose **Keep in tray** or dismiss the prompt to leave the doses for individual **Use**. Unchecked doses also stay in the tray without another prompt. If the chart changes during review, check the client again.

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

**Resume** covers eligible scans from the last 30 minutes. Restarting Chrome ends the offer. Older doses stay in the tray. If you also scanned while Windows was locked, [review those doses separately](#review-scans-after-unlock).

VaxLink cannot verify whether Panorama is still signed in. If Panorama asks you
to sign in again or stops responding, reopen the intended chart after signing
in and check what was saved before using a tray dose again. Seeing fields fill
on screen does not confirm that Panorama saved the record.

### Finish Multiple Immunizations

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
carry the next dose when the Agent, date and lot verify the assignment.

## Count and export inventory

1. Choose **Inventory** before scanning. These scans leave the chart unchanged.
2. Compare each row with the label. Enter the number of doses left under **Qty** and press **Enter**. The number beside **Tray** counts rows. In the example, two rows represent 15 doses.
3. Open **⋯** beside **Tray** and choose **Export CSV**. The spreadsheet includes the full tray and the original barcodes. Follow your clinic’s instructions for storing the file.

![Sample Inventory tray with two vaccines and their quantities. Recent Scans lists the lots and expiry dates.](images/inventory-tray.png){ width="440" }

## Choose the product barcode

Look beside the printed lot and expiry for the product barcode, often a small square GS1 DataMatrix. Another square code on the package may open a website. Scan only product labels. Check the product, formulation, lot and expiry against the unit you will use.

A retail or packaging barcode may omit the lot. If VaxLink says the barcode
has no lot number, scan the 2D package barcode that includes it. Look on the
vaccine vial, prefilled syringe or carton. You can also verify the lot on the
label and enter it in Panorama.

If the unit label is hard to scan and your clinic allows a carton scan, keep the carton with its contents and compare the printed details on both. Enter the quantity separately. Scanning one carton cannot tell you how many doses remain.

## Print barcode stickers

Follow your health unit’s labelling procedure. Open **Create barcode stickers** beside **Local Activity**.

- **The vial or syringe has no usable 2D barcode.** Choose **Lot and expiry** to make a sticker VaxLink can read for charting. **Product GTIN only** identifies the product for inventory and leaves out the lot and expiry.
- **The expiry date has changed.** [Check the expiry notice](#check-expiry-dates) and confirm the approved date for this exact lot before relabelling. Choose **Lot and expiry**. If the original barcode contains an old date that has passed, scanning it still blocks autofill.

1. Search the National Vaccine Catalogue or enter the details manually. If you include a product code (GTIN), use the code for the unit you are labelling. The carton and syringe may have different codes.
2. Check the product in the preview against the unit. For a **Lot and expiry** sticker, check the lot number and date too. If an extension applies, enter the approved date after selecting the lot and check it in the preview. Resolve any differences before printing.
3. Choose a sheet layout, including a fold-over option for syringes. Enter the number of stickers and the first unused position on the sheet.
4. Choose **Print stickers** or **Save as PDF**. Print on Letter paper at 100% or actual size.

[![Open the full-size sticker preview to see the product, lot, expiry and package code beside the barcode.](images/barcode-stickers.png)](images/barcode-stickers.png)

## The scanner beeped but nothing appeared

1. Before scanning again, check the original chart and saved record in Panorama. Open VaxLink on the workstation where you scanned. Check the selected tray and look for pending scans in **Recent Scans**.
2. If the dose still needs to go into a tray, choose **Immunization** or **Inventory**. Choose **Add** beside the pending scan and confirm **Add to tray**. You can select several pending scans at once.
3. If the scan is missing, check **Settings → Workstation → Scanner** for the connection status and last scan time. If you see **Scan unconfirmed**, account for the scan before dismissing the warning. Check unsaved work before refreshing a chart after an update.

Immunization requires a readable lot. Expired lots are for reference only. Inventory also accepts a valid product code (GTIN) without a lot.

Open **⋯** beside a pending scan to show or copy its barcode or choose **Discard**. When several scans are pending, select the ones you want and choose **Export CSV** to download them. **Clear pending** removes all pending scans, including any you left unchecked.

## The scan appeared, but chart entry is incomplete

| What staff see                                                    | What to check next                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Barcode is captured, but the lot or product is incomplete         | Compare the label with the decoded fields. Check for a catalogue warning in Settings. An unavailable catalogue cannot confirm a missing lot.                                                                                                                                                   |
| A working catalogue reports the lot missing                       | Check the product and lot on the package. If VaxLink cannot identify the Agent, complete the entry manually in Panorama. Choose **Contact VaxLink support** if offered. Review the details before sending.                                                                                     |
| **Lot is listed. Select it in Panorama and check the selection.** | Check the choices under the correct Agent and funding category. Select the exact lot if you can verify it. Follow local procedure if the choice remains uncertain.                                                                                                                             |
| The catalogue finds the lot, but Panorama does not                | Check Agent, formulation and funding. Training can have a limited lot list. For a production miss, contact the local Panorama Resolution Coordinator. In Multiple Immunizations, staff may need to delete the unfinished entry to complete the other entries. Check which entry is open first. |
| Only some chart fields filled                                     | Use the notice to find the field that needs attention. Finish the open form and save it in Panorama. If a tray dose needs review, check the saved record before reusing the dose.                                                                                                              |

If VaxLink recognizes the vaccine but cannot match it to a Panorama Agent, verify the vaccine and formulation in Panorama. In **Recent Scans**, open **⋯** beside the pending scan and choose **Ask VaxLink support to add the Agent mapping**. For a saved lot, open **⋯** beside the vaccine in the Immunization tray and choose **Report Agent mapping**.

When a lot appears in both funding categories, choose the appropriate category. Check eligibility under your program’s rules even if VaxLink finds a single match.

**Lot listed more than once** means Panorama offered entries with the same
label, including any expiry shown, under the same funding category.
VaxLink selects the first matching entry when the Lot field is blank and
keeps an existing matching selection. Check the selected lot, expiry and
funding in Panorama before saving. The warning appears even when optional
review notices are off.

## Copy or add barcodes

In either tray or **Recent Scans**, open **⋯** beside the scan and choose
**Show barcode** or **Copy barcode**. Neither action adds or uses a dose.
Some older rows show **Original barcode unavailable**.

**Discard** removes the selected row from that list. Discarding a recent scan leaves both trays unchanged. A dose in progress must be resolved before you can discard it from the tray.

Open **⋯** beside the tray heading and choose **Add by text**. Type or paste one barcode per line or separate them with commas. Choose **Add** to save them to the tray.

When you copy a barcode from the popup and paste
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
the same dose to the matching step. If the row changed or you switched away, check the original chart and tray before choosing the dose again.

### Reuse a medical directive

Turn on **Settings → Autofill → Immunization notes**, choose **Edit note** and save the text. Leave out client details. Anyone using this profile can reuse the note.

VaxLink fills only an empty **Comments** field. Panorama copies the grid comment to each immunization. If you choose **Add** to open ten more rows, Panorama refreshes that section. Check **Comments** again before choosing **Enter Details**.

### Check repeated vaccines and skipped doses

If the same Agent appears more than once, check the lots. Choose **Keep row** to keep one row and its date. VaxLink removes the other listed scans. **Undo** reverses the last single removal. You can also recover removed scans from **Recent Scans**. For intentional repeats, choose **Keep all rows**. VaxLink uses the scan order.

Choose **Delete** in Panorama to skip a detail. If VaxLink can confirm the
exact single-use scan was unused, it removes that scan from the tray. Choose
**Undo** on the chart or select the destination workflow and choose
**Add** on the matching row in **Recent Scans**, then confirm **Restore**.
If VaxLink needs staff to check the dose, it stays in the tray.

### Return a dose to the tray

If you confirm **Reset Form** after VaxLink deducted a dose from that entry,
choose **Add back to tray** to return one dose to the Immunization tray.
You can choose **Use** later when the chart is ready. If Panorama resets the
same verified Multiple Immunizations entry, VaxLink keeps the untouched grid
rows ready for the later details. If VaxLink started filling the chart and could not confirm the result, the dose stays reserved for review.

Changing **Holding Point Location** refreshes Panorama’s lot list. If there is one exact match under the same Agent and funding category, VaxLink can restore the lot. If Panorama clears
the field and the refreshed list excludes the scanned lot, VaxLink shows a
notice. **Add back to tray** appears when VaxLink previously deducted that dose.

![VaxLink floating tray with a Use button beside each of two available vaccine lots](images/chart-tray.png){ width="292" }

### Organize and reuse lots

Choose **Pin for reuse** when available to keep a lot in the Immunization tray without counting down doses. The quantity shows **∞**. Check the package and lot each time. Choose **Unpin** to return to one use.

To move lots between trays, select the rows and open **⋯** beside **Tray**. Choose the other tray. To reorder a row, drag its handle or use the Up and Down arrow keys.

To add a recent lot from a tray scan
or verified chart fill, open **Recent Scans**. Find the vaccine, lot and
expiry in the table, choose **Add**, then confirm **Add**. VaxLink
checks whether the selected tray already contains that lot.

## A tray dose is already in use

If a dose shows **In progress**, finish the immunization in Panorama. You can still use any remaining doses from that vial.
For Multiple Immunizations, finish **Enter Details** or remove the dose
assignment from the Multiple grid.

If a Single lot lookup fails and VaxLink confirms it cleared the selection,
the dose stays in the tray. Choose **Use** to try again.

If VaxLink cannot verify a fill, check the original client’s saved immunization
for the vaccine and lot in the notification. Choose **Yes, remove one
from tray** if the record includes that dose, or **No, keep in tray** if it
does not. Closing the question leaves the dose on hold. Choose **Recorded?**
in either tray view to reopen it. Each answer applies to one dose.

To empty the remaining tray, choose **Clear tray**, then **Confirm clear**.
Fields already filled in Panorama stay as they are. If the tray changes during
confirmation, review the updated tray and start again.

![Immunization tray with a dose in progress and another ready for review](images/immunization-tray.png){ width="440" }

## Download troubleshooting details

If the scanner beeped but the lot stayed blank, **Debug mode** can help your support team trace the scan. The log can show whether the scan reached the tray, what the catalogue matched and which fields VaxLink checked.

![Report an autofill issue with Record troubleshooting details selected. Download and Request Support are available.](images/troubleshooting.png){ width="440" }

1. Check **Settings → Workstation → Record troubleshooting details**. Recording is on by default in VaxLink Alpha and off in the regular release. It only captures events while it’s on. If you need to repeat a problem, use a fictional training record.
2. For a Multiple Immunizations issue, leave the tray as you found it. Save the log before turning recording off, which clears it. In production or development, save it before closing the browser. Packaged Alpha keeps the log across restarts.
3. Choose **Download** to save the file or **Request Support** to save it and open a draft to `innovation@wdgpublichealth.ca`. Choose **Open email again** if needed. **Report an autofill issue** opens these controls in a new tab.
4. The file can include barcodes, lots, expiry dates and tray details. Review the file and recipients before attaching it from Downloads. Share it only through an approved private channel. [Read what the log contains](privacy-assessment.md#what-debug-adds).

Include the VaxLink version, scanner model, whether you used training or production, the package type, printed lot, catalogue status and exact message. Use a fictional training record for screenshots.

### View activity totals

Open **Local Activity** to compare today’s counts with all recorded activity in this browser profile. **Download JSON** saves the totals separately from the troubleshooting log. Clearing the log leaves these counts in place.

![Local Activity with example workstation totals for scanning, charting, funding and tray use](images/local-activity.png){ width="440" }

## Reset workstation items

Open **Settings → Workstation → Reset**. Check the items to reset or use
**Select all**, then choose **Reset** to confirm.
**Local Activity counts** clears usage totals.
**Debug log** clears recorded events and keeps your recording preference.
**HUD position** returns the chart tray to its default position.
**Recent Scans** clears held scans, reusable lots and the history of removed
doses. **Empty both trays** clears Immunization and Inventory rows, including
doses awaiting review, and their add-back actions. Select both for a clean
workspace. If a fill is still in progress, finish it before resetting the trays.
Reset leaves Panorama records unchanged. **Forget saved scanners** stops the
reader and removes VaxLink’s saved scanner setup and Chrome serial permissions.

## Move, test or replace the scanner

If VaxLink cannot connect, another browser profile, copy of VaxLink or app may be using the scanner. Choose **Disconnect** in that copy or release the scanner in the other app. Check the USB cable and reconnect in your clinic’s profile.

Choose **Disconnect** before moving the USB plug. Wait for the reader to stop. Moving a cable, hub or dock breaks its open connection. After reconnecting, check Settings. The browser may ask you to choose the scanner again.

Open **Settings → Workstation → Scanner**. For a cordless scanner, use its paired cradle. If two identical scanners are connected, unplug the extra one.

- Choose **Set up** or **Change scanner**. New setups start with **Zebra DS8178 Live feedback**. For Standard USB CDC or Long range, open **Other scanner modes**. Choose **Connect scanner** and select the device. [See pairing instructions and setup barcodes](workstation-setup.md#program-the-zebra-ds8178).
- For **Live feedback**, you can choose **Use this scanner** as soon as the scanner replies. We recommend a test scan first to check that barcodes reach VaxLink. Closing setup first restores the previous capture setting.
- **Test scanner** lets you check a saved scanner. Scan a sample. For Live feedback, try the three sounds when the buttons become available. Choose **Finish test** to restore the previous capture setting. Samples in the test window stay out of charts and trays.

If pairing is stuck, open **Workstation → Reset**, check only **Forget saved
scanners**, and choose **Reset**. This keeps your trays and Recent Scans.
Choose **Scanner → Set up** to pair again. If Chrome reports that a permission
remains, remove VaxLink’s scanner permission in Chrome’s **Serial ports** settings.
