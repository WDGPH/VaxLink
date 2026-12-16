# What’s new in VaxLink 2.0

Thank you for showing us which steps slow you down in clinic. Your feedback helped us give you more control over what VaxLink fills in and make it easier to find out where a scan went.

Each [release candidate (RC)](https://github.com/WDGPH/VaxLink/releases) is a preview for testing. Compatibility between candidates is not guaranteed. [Check what to save before updating](workstation-setup.md#upgrading-from-1x-to-20).

## RC1 · More choice when charting

- You can [choose what VaxLink fills in](scanner-quick-guide.md#choose-what-vaxlink-fills-in). For example, VaxLink can fill in today’s date while you enter the time you gave the vaccine.
- If a field stays blank, [Debug mode](scanner-quick-guide.md#download-troubleshooting-details) can help your support team see where the scan went and which fields VaxLink checked. Recording must be on before the scan.
- One Immunization tray works for one vaccine or several. You can pin a lot for reuse and move scans between Immunization and Inventory.

## RC2 · Clearer tray counts

You can see how many entries are in each tray. Scanner setup instructions stay visible while you give Chrome permission to connect.

## RC3 · Matching doses and asking for help

- In Multiple Immunizations, VaxLink is better at matching each scanned dose to the right row when you choose **Enter Details**.
- You can now save the troubleshooting file and open an email draft in one step. Review and attach the file yourself.

## RC4 · Two ways to scan

With a Zebra DS8178, you can hear a different sound for each result or collect scans away from the cradle and review them when you return.

## RC5 · An easier way to recover a scan

If chart entry stops, you can check the original chart and move scans you still need into the tray without retyping the barcode.

## RC6 · More ways to identify a vaccine

VaxLink can recognize a product even if its lot is missing from the National Vaccine Catalogue. You can also print barcode stickers, including fold-over labels for syringes.

## RC7 · Less searching for a lot

If changing the Holding Point clears the lot, VaxLink can put it back when there’s one exact match. It also recognizes four more Beyfortus package barcodes.

## RC8 · Less typing in Comments

You can save a standard note, such as a medical directive, to fill a blank Comments field. Anything you’ve already typed stays in place.

## RC9 · More time to read messages

The countdown on a scan message pauses while you’re away from Panorama.

## RC10 · Easier scan review

For scans waiting for review, **Recent Scans** shows the vaccine and expiry date when available. VaxLink also recognizes the 1 mL HyperRAB vial and its carton. Only the carton barcode includes the lot and expiry.

## RC11 preview · More control after a scan

These changes were still in development on December 12, 2026. The [proposed RC11](https://github.com/WDGPH/VaxLink/pull/209) may change. **In the published RC10, unlocking can still fill the original chart automatically.**

- A new message can tell you when a scan went only to the tray. On a single form, VaxLink also shows which fields need a second look. If the same lot appears more than once, check the selected entry before saving.
- In the preview, unlocking leaves the chart unchanged. [Review scans taken while locked](scanner-quick-guide.md#review-scans-after-unlock), check the client’s name and select only their doses. The list covers the last 30 minutes. Older scans stay in the tray.
- You can paste several barcodes at once or copy one from a saved scan. Expiry dates now use the same format throughout VaxLink, such as 2028-04-30.
- You can test a scanner from Settings. In RC11, Live feedback setup requires a sample scan. A low beep followed by a high beep means a scan needs your attention.

## In development · Live feedback

Once the scanner replies, you can finish setup without a sample. We recommend a test scan to check that barcodes reach VaxLink. **Needs attention** now sounds a long high beep followed by a long low beep. **Expired** still sounds three long low beeps.

[Check what to export before upgrading from 1.x](workstation-setup.md#upgrading-from-1x-to-20) · [Start charting](scanner-quick-guide.md#record-an-immunization)
