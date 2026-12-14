# VaxLink Extension

VaxLink reads vaccine barcodes, looks up lots in the National Vaccine Catalogue,
and fills supported Panorama forms.

## Panorama Training Site

First test VaxLink in the Panorama training environment using fictional training
records.

For automatic entry, allow access to all [three Panorama hosts](../../docs/architecture.md#chart-boundary) and keep one immunization tab open. Check for unsaved work before reloading existing charts after an installation or update.

Check **Immunization** on single provider-recorded and non-provider-recorded forms and on the multiple
immunizations grid and detail steps. Check **Inventory**, then capture a scan
while the workstation is locked and review it after unlock.
Automated URL and routing tests do not verify the live training site's DOM,
scanner hardware, or organization-specific access.

## Main Pieces

- `popup.js` shows the Immunization and Inventory tabs, Settings, and Local Activity.
- `popup-inventory.js` renders the trays, requests changes, and exports Inventory to CSV.
- `content.js` starts the chart integration. `chart/` reads and fills fields, and `multiple/session.js` follows the scanned doses through Details.
- `background.js` starts the service worker. The `worker/scanner/`, `worker/tray/`, and `worker/catalogue/` folders handle scan delivery, saved doses, and vaccine lookup.
- `scanner-settings.js` provides scanner connection controls within the popup Settings view.

## Storage Model

Trays, saved settings, catalogue data and activity counts stay in this browser profile. Packaged Alpha records troubleshooting details by default and retains them across restarts. In production and unpacked development, recording starts off and any log lasts for the browser session. See [storage keys](../../docs/architecture.md#key-storage-keys) and [what a download includes](../../docs/privacy-assessment.md#what-debug-adds).

## Dedicated Scanner Channel

Scanner capture uses a Chrome offscreen document and dedicated worker instead of page-level keyboard, paste, or input interception. Use **Settings → Workstation → Scanner** to pair the scanner and check its connection. The popup can then be closed.

This channel requires Chrome 114 or newer because it uses the offscreen `WORKERS` lifecycle reason.

[Choose the scanner mode](../../docs/workstation-setup.md#choose-a-scanner-setup) that matches the device. Live feedback uses SSI packets. Standard USB CDC and Long range use text with line endings. Turn off keyboard output.

On an awake, locked workstation, scans can reach the selected tray. After unlocking, [check the client before selecting doses](../../docs/scanner-quick-guide.md#review-scans-after-unlock). Test sleep and wake separately.

## Testing

Static checks:

```bash
cd apps/extension
node --check content.js
node --check popup.js
node --check popup-inventory.js
```

Full suite (lives in `apps/extension-tests/`, outside this directory, so it never ships in the Chrome Web Store zip):

```bash
cd apps/extension-tests
npm test
```

Automated checks cover barcode parsing, Panorama form detection and autofill,
scan delivery and recovery, repeated scans, tray updates, and Inventory exports.
