# Set up a scanning workstation

Designate one browser and one profile for scanning on each clinic workstation. Each browser profile and VaxLink installation has its own scanner connection and trays. Record the workstation configuration before staff start scanning.

## Upgrading from 1.x to 2.0

Starting with 2.0.0-rc6, updating a 1.x installation clears its trays, held scans,
historical analytics, troubleshooting data, preferences and saved barcode scanners.
Export any reports you need before updating. Keep the scanners connected so the
browser can revoke their serial permissions. If a scanner was unplugged, check
the browser’s **Serial ports** permissions or ask your administrator about managed grants.
After the upgrade, use **Settings → Workstation → Scanner → Set up** to pair a scanner again and
check your autofill choices before scanning. Existing Panorama records and downloaded reports stay at their destinations.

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

1. Install the clinic channel in the designated profile. Keep training and development installations identifiable. Ordinary browser sync can install VaxLink on another computer. Tray items, held scans and pairing choices stay local to the installation.
2. Choose a scanner setup below. Use USB serial capture and disable keyboard output. Scan a training barcode into a focused blank text editor. Characters appearing there indicate keyboard output is still enabled.
3. Open **VaxLink → Settings → Workstation → Scanner → Set up**. Choose the setup, select **Connect scanner**, then choose the device. Scan into Inventory and confirm that the sample reaches this station’s tray.
4. Close the popup and run the lock procedure below on an awake workstation. Record the results against the actual model, cradle, browser and profile. Test sleep and wake separately.
5. If the clinic copies browser profiles, test a copied profile on its destination workstation, including the contents present immediately after the copy. If it uses remote desktops, verify where the USB device is attached, where the browser runs and where the scan is saved. Record each combination separately.

## Choose a scanner setup

| Setup                      | What to expect                                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Standard USB CDC           | Use an existing USB CDC configuration or a generic serial scanner. The device controls its own beep.                                                    |
| Zebra DS8178 live feedback | The scanner uses SSI over USB CDC. VaxLink sounds a result after checking the barcode and catalogue. The normal decode beep is off.                     |
| Zebra DS8178 long range    | The scanner uses USB CDC and can store scans away from its cradle. Its decode beep confirms capture. VaxLink queues arrivals without sounding a result. |

Existing USB CDC scanners keep their saved setup. Use the Zebra options only with the DS8178 and its USB cradle.

![Scanner setup with Zebra DS8178 live feedback selected and the programming instructions expanded](images/scanner-setup.png){ width="500" }

### Program the Zebra DS8178

1. Upload any stored scans. Choose **Disconnect** in **VaxLink → Settings → Workstation → Scanner** before programming.
2. Connect the cradle to the workstation by USB. If the handheld needs pairing, scan the pairing barcode printed on that cradle. Wait for the low-high connection beep. Keep the handheld near the cradle while programming.
3. Choose **Set up** or **Change scanner** in VaxLink and check the selected mode. A new workstation starts with **Zebra DS8178 Live feedback**. Open **Other scanner modes** for Standard USB CDC or Long range. Open the matching barcode below and scan it once. Each barcode clears custom defaults and settings before applying its mode. For a printed copy, download the mode’s PDF here or under **Program your Zebra DS8178** in the extension and print at 100% scale.
4. Wait for the USB port to return, then choose **Connect scanner** and select the device. If the port stays missing, ask IT to check whether the workstation’s USB device controls allow the cradle in its new mode.

??? info "Live feedback"

    In Settings, choose **Test scanner** and scan a sample. Test scans stay out of charts and trays. When SSI has replied or a sample has arrived in SSI packet format, test the three result sounds. Choose **Finish test** to restore the previous capture setting.

    VaxLink checks for an SSI reply when it opens an explicitly selected Zebra USB port in Live feedback. If there is no reply, check that the scanner uses **SSI over USB CDC**, then scan a sample. A reply confirms SSI commands reach the scanner. A sample in SSI packet format confirms barcode delivery. If Settings asks you to choose the scanner again, use **Change scanner** to enable the connection check on that workstation.

    During setup, scan a sample while the test window is open. The sample stays out of charts and trays. Choose **Use this scanner** after the sample arrives to save the device and start regular capture. Closing the window first restores the previous capture setting. If the scanner only beeps and no sample arrives, check the Live feedback programming barcode and try again.

    ![DS8178 Live feedback programming barcode](images/ds8178-live-feedback.png){ width="266" }

    [Download Live feedback setup (PDF)](downloads/vaxlink-ds8178-live-feedback.pdf)

??? info "Standard USB CDC"

    If the scanner already uses USB CDC, skip programming and connect it in VaxLink. After connecting, scan a sample and check the selected tray.

    ![DS8178 Standard USB CDC programming barcode](images/ds8178-standard-usb-cdc.png){ width="240" }

    [Download Standard USB CDC setup (PDF)](downloads/vaxlink-ds8178-standard-usb-cdc.pdf)

??? info "Long range"

    Finish any scanner test and choose the workflow before docking to upload stored scans. Check the tray and any pending scans in **Recent Scans**.

    ![DS8178 Long range programming barcode](images/ds8178-long-range.png){ width="266" }

    [Download Long range setup (PDF)](downloads/vaxlink-ds8178-long-range.pdf)

For workstation checks, see [Check the Zebra DS8178 setups](scanner-acceptance.md#check-the-zebra-ds8178-setups). For cradle settings and pairing sounds, see the [Zebra DS8178 Product Reference Guide](https://www.zebra.com/content/dam/support-dam/en/documentation/unrestricted/guide/product/ds8178-prg-en.pdf).

## Before clinical use

Confirm the station’s workflow and autofill settings with the clinical and privacy leads. Check the saved choices on the installed profile. The [privacy assessment guide](privacy-assessment.md) describes each switch and both diagnostic downloads.

![VaxLink Settings with Autofill open, showing workflow choices and chart field defaults](images/settings.png){ width="440" }

Start in Inventory with representative products, formulations and package sizes. VaxLink recognizes nirsevimab as the Panorama agent RSVAb. Check each presentation against its label and the catalogue. In training, use fictional records to try a single entry, several immunizations, an interrupted scan and a missing lot. Verify scan recovery after locking and unlocking the station. Ask an authorized Panorama administrator to confirm production lots and funding choices before clinical rollout.

[Workstation acceptance procedure](scanner-acceptance.md)
