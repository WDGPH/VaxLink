# Set up a scanning workstation

Use one browser profile and one copy of VaxLink for scanning on each workstation. Browser sync may install the extension elsewhere. Each installation keeps its own scans, trays and scanner connection.

For an existing station, go to [scanner setup sheets](#program-the-zebra-ds8178) or [troubleshooting](#troubleshoot-a-workstation).

## Upgrading from 1.x to 2.0

Upgrading a 1.x installation to 2.0 resets VaxLink. It clears both trays, held scans,
historical analytics, troubleshooting data, preferences and saved barcode scanners.
Export any reports you need before updating. Keep the scanners connected so the
browser can revoke their serial permissions. If a scanner was unplugged, check
the browser’s **Serial ports** permissions or ask your administrator about managed grants.
After the upgrade, use **Settings → Workstation → Scanner → Set up** to pair a scanner again and
check your autofill choices before scanning. Existing Panorama records and downloaded reports stay at their destinations.

**Testing VaxLink Alpha?** Release candidates are previews. Scans, settings and
scanner connections may not carry over between builds. Finish pending work and
export any reports you need before updating. Check the scanner, notification
durations and autofill settings afterwards. Date, time, reason and consent each
default to on unless you turned that field off individually.

If an older pending scan is visible but its actions are disabled, check the
original chart before rescanning. [Resetting Recent Scans](scanner-quick-guide.md#reset-workstation-items)
clears all pending scans, reusable lots and removed-dose history together.

## Install or update VaxLink

1. Use your health unit’s approved Chrome Web Store link. **VaxLink** and **VaxLink Alpha** have separate listings. Keep other copies disabled in this profile.
2. Confirm the approved version in the VaxLink popup. Store installations update automatically. If your team [installs from a GitHub release](RELEASING.md#installation-and-updates), verify and install each update manually.
3. Check VaxLink’s site access in Chrome. Automatic entry requires access to [all three Panorama sites](architecture.md#chart-boundary) so VaxLink can detect other open charts, even during training.
4. Check for unsaved work before reloading open Panorama tabs. Start with a fictional record in Panorama Training.

## Workstation details

| Record for this station                                | Local value |
| ------------------------------------------------------ | ----------- |
| Workstation identifier and Windows version             |             |
| Designated browser, version and profile                |             |
| VaxLink channel and version                            |             |
| Scanner model, handheld and cradle identifiers         |             |
| USB mode and VaxLink scanner profile                   |             |
| USB socket, hub or dock and power source               |             |
| Screen lock, sleep, hibernation and USB power settings |             |
| Tester, date and acceptance result                     |             |

If you copy a browser profile, check what data arrived on the destination computer. For remote desktops, record where the scanner connects, where the browser runs and where the scan appears. Test each arrangement separately.

## Choose a scanner setup

| Setup                      | What to expect                                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Standard USB CDC           | Use an existing USB CDC configuration or a generic serial scanner. The device controls its own beep.                                                    |
| Zebra DS8178 Live feedback | The scanner uses SSI over USB CDC. VaxLink sounds a result after checking the barcode and catalogue. The normal decode beep is off.                     |
| Zebra DS8178 Long range    | The scanner uses USB CDC and can store scans away from its cradle. Its decode beep confirms capture. VaxLink queues arrivals without sounding a result. |

![Scanner setup with Zebra DS8178 Live feedback selected and the programming instructions expanded](images/scanner-setup.png){ width="500" }

1. Open **Settings → Workstation → Scanner**. Choose **Set up** or **Change scanner**. New setups start with **Zebra DS8178 Live feedback**. Open **Other scanner modes** to change it.
2. Match the mode to the scanner. If you need to [program the Zebra DS8178](#program-the-zebra-ds8178), follow the steps below first. For other scanners, use **Standard USB CDC** and configure the scanner for USB serial output only.
3. We recommend checking for keyboard output. With a blank text editor in focus, scan a training barcode. If text appears, disable keyboard output before continuing.
4. Choose **Connect scanner** and select the device. For **Live feedback**, choose **Use this scanner** once the scanner replies. We recommend a test scan first to confirm that barcodes reach VaxLink. The sample stays out of charts and trays. You can also try the three sounds. Closing setup first restores the previous capture setting.
5. For an optional check after setup, choose **Inventory**, scan a sample with a lot number and check that it appears once in this workstation’s tray.

### Program the Zebra DS8178

1. Upload any stored scans. Choose **Disconnect** in **VaxLink → Settings → Workstation → Scanner** before programming.
2. Connect the cradle to the workstation by USB. If the handheld needs pairing, scan the pairing barcode printed on that cradle. Wait for the low-high connection beep. Keep the handheld near the cradle while programming.
3. **Each barcode clears custom defaults and settings.** Open the section for your chosen mode and scan its barcode once. For a printed copy, download the matching PDF here or under **Program your Zebra DS8178** in the setup window. Print at 100% scale.
4. Wait for the USB port to return. In [scanner setup](#choose-a-scanner-setup), confirm the mode and continue with the keyboard check.

??? info "Live feedback"

    ![DS8178 Live feedback programming barcode](images/ds8178-live-feedback.png){ width="266" }

    [Download Live feedback setup (PDF)](downloads/vaxlink-ds8178-live-feedback.pdf)

??? info "Standard USB CDC"

    Skip programming if the scanner already uses standard USB CDC.

    ![DS8178 Standard USB CDC programming barcode](images/ds8178-standard-usb-cdc.png){ width="240" }

    [Download Standard USB CDC setup (PDF)](downloads/vaxlink-ds8178-standard-usb-cdc.pdf)

??? info "Long range"

    Finish any scanner test and choose the workflow before docking to upload stored scans. Check the tray and any pending scans in **Recent Scans**.

    ![DS8178 Long range programming barcode](images/ds8178-long-range.png){ width="266" }

    [Download Long range setup (PDF)](downloads/vaxlink-ds8178-long-range.pdf)

[Test each scanner mode](scanner-acceptance.md#check-the-zebra-ds8178-setups). For cradle settings and pairing sounds, see the [Zebra DS8178 Product Reference Guide](https://www.zebra.com/content/dam/support-dam/en/documentation/unrestricted/guide/product/ds8178-prg-en.pdf).

## Before clinical use

Confirm the station’s workflow and autofill settings with the clinical and privacy leads. Check the saved choices on the installed profile. The [privacy assessment guide](privacy-assessment.md) describes each switch and both diagnostic downloads.

![VaxLink Settings with Autofill open, showing workflow choices and chart field defaults](images/settings.png){ width="440" }

1. In **Inventory**, check representative products, formulations and package sizes against the label and catalogue. For example, VaxLink identifies nirsevimab as the Panorama Agent RSVAb.
2. In Panorama Training, try a single entry, several immunizations, an interrupted scan and a missing lot. Test [scanning while Windows is locked](scanner-acceptance.md#capture-with-windows-locked) separately from sleep and wake.
3. Ask an authorized Panorama administrator to confirm production lots and funding choices.

Record the [workstation test results](scanner-acceptance.md) and show staff [where to find their scans](scanner-quick-guide.md#find-your-scan).

## Troubleshoot a workstation

- **No USB port appears.** Check the USB connection, the scanner mode and whether workstation policies allow the device and Web Serial. If another profile or app has the port open, disconnect there first.
- **Live feedback reports no reply.** A reply confirms that commands reach the scanner. Scan a sample to check that barcodes also reach VaxLink. If it fails, cancel setup and check that the scanner uses **SSI over USB CDC**. If prompted, use **Change scanner** to select the device again.
- **A saved scanner stops working.** Under **Settings → Workstation → Scanner**, choose **Test scanner**. Scan a sample and choose **Finish test** to restore the previous capture setting. [Check for a missing scan](scanner-quick-guide.md#the-scanner-beeped-but-nothing-appeared) before repeating a clinical scan.
- **The catalogue is unavailable.** Check access to `https://nvc-cnv.canada.ca/fhir/v2/Bundle/NVC`. Choose **Settings → Workstation → National Vaccine Catalogue → Recheck**.

If the issue continues, [collect troubleshooting details](scanner-quick-guide.md#download-troubleshooting-details) and follow your health unit’s support process.
