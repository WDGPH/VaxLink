# Check scanner capture and chart protection on a workstation

Use these checks to test a scanner, browser profile and VaxLink version together. If you are setting up a workstation for the first time, [install VaxLink and connect the scanner](workstation-setup.md) first.

## Prepare one training run

1. Use the approved package in a training profile. For a manual install, [verify and load the ZIP](RELEASING.md#installation-and-updates). Keep extra copies disabled until the conflict check.
2. Use only fictional records in Panorama Training and known sample barcodes. Record the [workstation details](workstation-setup.md#workstation-details), starting tray contents and pending scans. Under **Settings → Workstation**, turn on **Record troubleshooting details** for the test.
3. For each check, record the time, sample order, expected and actual destinations, chart fields before and after, and any interruption. The log cannot tell you whether the scanner missed a barcode or Panorama saved a record.
4. Choose **Immunization** and open a fictional chart. Scan a packaging code without a lot. Check that VaxLink asks for the product label and leaves the chart and tray unchanged. Scan the label with the lot and compare the result with the printed lot.

## Capture with Windows locked

Keep the browser running and Windows awake during lock checks. Use Live feedback or Standard USB CDC here and for **Resume**. Test [Long range uploads](#check-the-zebra-ds8178-setups) separately.

1. Select Immunization, open a Single Immunization training form and record its starting fields. Confirm the scanner is connected. Close the popup and lock Windows with Win+L.
2. Scan five known samples in a recorded order. Scan the same barcode twice consecutively.
3. Unlock and open VaxLink. Open the **Immunization Tray**. Account for five new entries in capture order, including both copies of the repeated barcode. Check that unlocking and opening the popup left the training chart untouched.
4. Repeat in Inventory. Account for five new Inventory tray entries in the same order. Confirm that neither workflow filled the chart.
5. Repeat a lock with the cradle disconnected during the session. After unlocking, check the scanner status and reconcile the samples against the tray. Lock and unlock without scanning. Check that no new scans appear.
6. Run a separate sleep and wake test. Record which samples arrived before sleep and after wake, and whether the reader needed reconnecting.

### Review doses after unlocking

Choose **Immunization** and turn on automatic entry. Scan recognized, unexpired single-use samples with a lot number in the checks below. The checklist can include doses from earlier tests and other clients. Confirm the client’s name on the chart before selecting doses.

1. Leave a Multiple Immunizations grid in the foreground with room for three doses. Lock Windows and scan three samples, including two with the same Agent and different lots. Unlock to the same grid and check that it stays empty. Choose **Review scans taken while locked**, select the two same-Agent doses and choose **Fill selected doses**. Check that they fill in capture order and the unselected dose stays available. Check the repeated-Agent warning, select **Enter Details**, cancel once, then confirm and check the Agent and Lot at each step.
2. Repeat with a second supported Panorama tab open. Confirm there is no lock review checklist and the scans stay in the tray. Repeat with one chart, open the checklist, then switch to another sample record or replace the form. Confirm the old checklist cannot fill the changed chart.
3. Open a ready Single Immunization training form. Lock Windows, scan two eligible samples and unlock. Check that the form stays unchanged until **Fill selected doses** and that you can select only one dose. Repeat on an empty form with automatic entry off and check that the checklist stays hidden. Turn it back on. Each unused dose should leave the checklist 30 minutes after its scan and remain in the tray for **Use**.

## Resume live scans after stepping away

1. Start with one supported training chart and a ready Multiple Immunizations grid. Finish any earlier locked scan reviews first. Turn grid and Date autofill on. Leave the grid for another application, an unrelated Chrome tab or a minimized browser. Repeat for each way of leaving.
2. Scan two eligible sample doses while away. Return to the same chart within 30 minutes and check the client’s name. Check that both doses are in the Immunization tray and the grid remains empty until you choose **Resume 2 scans**. Use Tab and Enter for one attempt. Check the Agent and Date on each row in receipt order. Switch away without scanning and return again. Check that an empty pause shows no Resume notice.
3. Scan three samples while away with room for two rows. Choose **Review tray**, then **Resume 2 of 3**. Check that the third dose remains available in the tray. Repeat with Date autofill off and check that the Agent fills while VaxLink leaves the Date for you to enter.
4. Scan a sample while away, then lock Windows and scan a second sample. Unlock to the same grid. Check that neither dose fills automatically. Use **Review scans taken while locked** for the dose scanned while locked and check for **Resume** separately for a scan waiting on the original grid.
5. After a waiting scan arrives, open a second supported Panorama tab and close it before you return. Check that the original offer stays closed. Repeat after refreshing the original chart at the same URL and after using Back and Forward. Check the chart and tray before using any dose.
6. If Panorama redraws a Date control, check that VaxLink waits on the original row and checks the Date before continuing. During a delayed fill, try leaving the form after Agent appears, including Back or Refresh. Check that later rows stay unchanged. If VaxLink asks you to review a possible write, check the original chart and tray or **Recent Scans** before reusing the dose.

## Check the Zebra DS8178 setups

Record the handheld and cradle firmware. Use the [setup sheet for each mode](workstation-setup.md#program-the-zebra-ds8178). Test Live feedback, Long range, Standard USB CDC and then Live feedback again. Finish any scanner test before uploading stored scans. Complete the upload and disconnect VaxLink before each change. After programming, wait for the USB port to return and reconnect.

### Connect a new Live feedback scanner

1. Choose **Connect scanner** and select the device. After the scanner replies, check that setup recommends a sample and enables **Use this scanner**. Choose it without scanning. Confirm that regular capture starts.
2. Repeat setup. Scan a sample, try the sounds and confirm that the sample stayed out of charts and trays. Choose **Use this scanner**. In Inventory, scan again and verify that the tray receives the sample once. Reopen Settings and check for **Test scanner**.
3. In a separate run, select Live feedback while the handheld still uses Standard USB CDC. Check that setup cannot finish. Choose **Cancel setup** and check the previous capture setting. Program the handheld for Live feedback before returning it to use.

### Check sounds and uploads

| Exercise                           | What to check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Live feedback with Panorama closed | In Inventory and Immunization, scan a known vaccine, a sample that needs attention and a known expired sample. Listen for one short high beep, a long high beep followed by a long low beep and three long low beeps respectively. Compare the timing of the pair with the first two expired beeps. Check that the scanner gives just one result sound for each scan, with no earlier decode beep. Check the tray and messages separately.                                                                                                                                  |
| Live connection and test           | Use **Test scanner** to request each sound. Scan a sample in the test and check that it stays out of trays and charts without a vaccine result sound. Finish the test and check regular capture. Try a scan after idle, disconnect and reconnect USB, then try another scan. Check that results from a closed connection do not sound after reconnecting.                                                                                                                                                                                                                   |
| Long range in both workflows       | Away from the cradle, scan known samples, including two identical captures and samples that need attention or show an expiry issue. Select the intended workflow and dock the scanner in its powered cradle. Count arrivals, including both identical captures, and compare their order with your sample list. Check the tray and held scans. Keep a single form or the Multiple Immunizations grid open and confirm its fields stay unchanged until you choose to use a dose. Listen for the scanner’s capture beep and confirm the upload gives no VaxLink result sounds. |
| Standard USB CDC                   | Reconnect an existing USB CDC setup or a generic scanner. Check that its regular capture and routing continue and that VaxLink sends no result sounds.                                                                                                                                                                                                                                                                                                                                                                                                                      |

Record whether docking reliably starts upload after an out-of-range scan. Automatic reconnection on return to radio range requires a separate check. Bring the scanner back to its cradle before its memory fills, and keep it powered until you have reviewed the upload.

For SSI, check the cradle’s USB serial control signals (DTR and RTS) and confirm the first result after idle sounds once. If you can observe serial traffic during an interrupted connection, check what the scanner sounds when VaxLink retries a command whose acknowledgement did not arrive.

## Other release checks

| Exercise                                                              | What to check                                                                                                                                             |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Delay opening, then disconnect before the port opens                  | The reader closes and accepts zero scans. Disconnect an unrelated serial device while scanning and confirm the status still describes the working reader. |
| Delay a fill, then switch tabs, switch from Chrome to Edge, or lock   | The background chart receives no new writes after the switch. Review the original chart if a write had already started. Repeat each change separately.    |
| Try to use the last dose from two training charts                     | Only one begins filling. Check the staff message in the other chart. Repeat with a pinned item and an item holding two doses.                             |
| Open production and Alpha on the same training chart                  | Check the conflict notice. Try a hardware scan and manual tray use. Check both trays and the original chart before removing the extra installation.       |
| Change USB sockets, disconnect the hub, then replace a broken scanner | Run a test scan after each change. Try two identical units connected together. Replace a cordless handheld and its cradle in separate runs.               |
| Slow local storage, unavailable catalogue and delayed chart response  | Exercise each separately. Check where the scan was saved, the staff message and the next safe action.                                                     |
| Update VaxLink while a training chart stays open                      | If the old chart script still responds, verify that the scan is held and the message says to check unsaved work before refreshing.                        |

For the update check, record if the browser removed the old chart script. In that case, confirm that the chart received no new fields.

### Copy and paste barcodes

In both trays, paste a mixed batch through **⋯ → Add by text**, using commas,
line breaks and a quoted barcode with a comma. Check that successful entries
stay in order and only failed entries remain to correct. Copy a barcode from a
tray and from **Recent Scans**. Compare the copied text with the original and
check that the tray count and chart stay unchanged. Paste a copied barcode
whose lot includes a comma into an empty entry and check that the saved lot
still includes the comma. Reopen the popup and paste it again. Cancel the
choice once, then paste it as one barcode and check the lot.

### Clear the tray

With an Immunization dose awaiting review, click **Clear tray**
twice and check that the same question stays open. Answer it and check that
only that dose changes. With two doses awaiting review, open the first
question, then choose **Recorded?** on the second row. Check the
vaccine and lot in the question before answering. Verify the first dose still
awaits review. Repeat with a dose still assigned to the Multiple grid.
Check the guidance to finish or release it. Reset the unsaved grid and check
that you can clear the tray again. Add a sample during **Confirm clear** and
check that the changed tray stays intact.

In Settings, reset **Recent Scans** and **Empty both trays** together with
one scan on hold and one dose awaiting review. Check that both disappear
and the dose question closes. Repeat during an active fill and check that
nothing resets.

### Check Single Immunization notices

Scan while an open Single form already contains a vaccine. Confirm the saved
tray receipt explains how to continue and the chart stays unchanged. Repeat
with another tab active. Confirm that no desktop notification appears, then
open VaxLink and check the receipt and scan time in the popup. Test with
review notices off and confirm the scan still saves to the tray.

On a Single form, scan a retail barcode without a lot and check for the 2D
package barcode instruction. With a sample that fills only some fields,
check that the notice says what to finish and that the record remains for
staff to save. For a sample with differing known expiry dates, check the
source labels and confirm that the earliest date determines expiry status.

On a sample chart with identical enabled Lot entries in one funding category,
turn review notices off and scan the lot. Check that the first matching entry
is selected and **Lot listed more than once** stays visible through autofill.
Repeat with a matching Lot already selected and check that VaxLink keeps it
and describes it as already selected. Choose a Lot yourself, dismiss the
warning or reset the form and check that it clears. If the lot appears in
both funding categories, check that staff still choose the category.

### Check for conflicts across profiles, tabs and installations

Open the training scanner in a second browser profile and leave it connected there. In the designated profile, try connecting to the same scanner. Check that VaxLink explains how to release it. Disconnect in the second profile and verify the designated profile can connect and capture one sample.

Open two supported training charts in the same profile, first in separate tabs and then in separate windows. Check the notice on the chart and in the Immunization popup. Select the intended ready chart and scan one sample with automatic entry on. Check that both charts stay unchanged and locate the scan in the tray or pending scans. Close the extra chart, then repeat by navigating it away. In both cases the notice should clear. Check that closing the second chart does not assign the earlier scan.

Both installations in the conflict check must support conflict detection.
When a production release that detects conflicts is unavailable, extract the Alpha
package to two different folders and load both in the same training profile.
Refresh the fictional chart and verify the two-copy warning. Record the
channels you actually tested. Disable the extra copy and check unsaved work
before refreshing again.

## Check Local Activity during the same run

1. In Inventory, note the **Inventory exports** and **Scanner captures** counts.
   Export the tray once. Check that Today and All time each rose by one export,
   then download the Local Activity JSON and compare its totals.
2. Repeat while scanning one fictional sample. Check for one more export, one
   new scanner capture and one new Inventory row. Record the sample order.
3. On a fictional training chart, turn automatic funding selection off. With
   troubleshooting recording off, trigger one funding prompt and choose a category. Check the
   daily prompt and choice counts. Repeat with recording on and export the
   troubleshooting log. Check the prompt reason and choice, then turn collection off and
   confirm that both daily counts still include both attempts.
4. On the Multiple grid, fill a row from the tray and choose **Enter Details**.
   Repeat after switching away and returning. Record the Agent, Lot and dose
   availability in each case, including whether Panorama replaced the grid row.

## Record and share results

[Download troubleshooting details](scanner-quick-guide.md#download-troubleshooting-details) for each installation before turning recording off or switching copies. In production and development, download before reloading VaxLink or restarting the browser. Packaged Alpha keeps the log across restarts. Review each file for earlier events. Share only what is needed through your health unit’s approved support process.

Record the result for the exact package and workstation you tested. Browser simulations cannot confirm that a physical scanner worked while Windows was locked.
