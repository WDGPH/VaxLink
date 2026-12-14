# Security Policy

## Report a vulnerability

Email **innovation@wdgpublichealth.ca** privately. Include the affected version, impact and steps to reproduce the issue if available. Use fictional examples and leave out client details. Please keep suspected vulnerabilities out of public GitHub issues.

We aim to acknowledge reports within two business days. The time to fix an issue depends on our assessment. We test and release fixes through the same process for VaxLink and its dependencies. We contact affected pilot partners when they need to act.

## Extension data and network access

VaxLink downloads the public vaccine catalogue over HTTPS and looks up scans in the browser. Opening a product monograph requests a product-specific catalogue page and can open Health Canada’s website. VaxLink reads and changes fields on supported Panorama immunization pages within the staff member’s signed-in session. Staff review and save the clinical record in Panorama.

Chrome grants tab address access on the three supported Panorama hosts. VaxLink reads those addresses to count open immunization pages across browser windows. It keeps only matching tab IDs and a revision for the browser session. Content scripts run on the immunization entry paths listed in the manifest.

The browser profile stores trays, held scans, recently removed doses, settings and activity counts. Reusable lots stay in session storage. **VaxLink Alpha records troubleshooting details by default and keeps them across browser restarts.** Production and development start with recording off and keep any log only for the browser session.

VaxLink adds no encryption to these stores. Workstation and profile controls protect them. Check older installations for remaining inventory data. Review files, clipboard copies, printed labels and email drafts separately.
