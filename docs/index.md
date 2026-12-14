# VaxLink

VaxLink helps you record immunizations in Panorama. Scan a vaccine barcode to look up the product and lot. Check the details against the package and **save the record in Panorama**. You can also count stock in Inventory without opening a chart.

[Read what changed in 2.0](release-notes.md). If your team is testing VaxLink Alpha, use the [Alpha manual](https://docs.phiz.ca/vaxlink/prerelease/). For the regular release, use the [stable manual](https://docs.phiz.ca/vaxlink/).

**Upgrading from 1.x?** [Export the reports you need first](workstation-setup.md#upgrading-from-1x-to-20). The update clears local scans, settings and scanner connections. Your Panorama records stay in place.

## Nurses and clinic teams

- [Record one or more immunizations](scanner-quick-guide.md#record-an-immunization) or [use a saved dose](scanner-quick-guide.md#use-a-saved-dose).
- [Choose what VaxLink fills in](scanner-quick-guide.md#choose-what-vaxlink-fills-in) or [adjust how long scan messages stay on screen](scanner-quick-guide.md#adjust-scan-notifications).
- [Find a missing scan](scanner-quick-guide.md#the-scanner-beeped-but-nothing-appeared), [review scans after unlocking](scanner-quick-guide.md#review-scans-after-unlock) or [check an incomplete entry](scanner-quick-guide.md#the-scan-appeared-but-chart-entry-is-incomplete).

## Vaccine inventory staff

- [Count and export inventory](scanner-quick-guide.md#count-and-export-inventory) or [move a scan between trays](scanner-quick-guide.md#organize-and-reuse-lots).
- [Check an expiry extension](scanner-quick-guide.md#check-expiry-dates) or [print barcode stickers](scanner-quick-guide.md#print-barcode-stickers) when a unit has no 2D barcode.

## Public health unit IT support

- [Install or update VaxLink](workstation-setup.md#install-or-update-vaxlink) and [choose a scanner setup sheet](workstation-setup.md#program-the-zebra-ds8178).
- [Test the workstation in Panorama Training](scanner-acceptance.md) or [troubleshoot a problem](workstation-setup.md#troubleshoot-a-workstation).
- [Use Debug mode to trace a scan](scanner-quick-guide.md#download-troubleshooting-details).

## Privacy staff

- [Follow a scan](privacy-assessment.md#follow-one-scan), [check what stays on the workstation](privacy-assessment.md#what-stays-on-the-workstation) and [see what can leave it](privacy-assessment.md#when-can-a-copy-leave-the-profile).
- [Review troubleshooting logs](privacy-assessment.md#what-debug-adds) and [complete your local privacy assessment](privacy-assessment.md#decisions-to-record-in-your-local-pia).

## Developers and maintainers

- [Set up the project](contributing.md), [find the code behind a scan](architecture.md) or [replay a Multiple Immunizations visit](contributing.md#replaying-a-multiple-detail-visit).
- [Check vaccine matches](contributing.md#nvc-agent-coverage), [prepare a release](RELEASING.md) or [report a security issue privately](security.md).

Wellington-Dufferin-Guelph Public Health developed VaxLink. [MIT licence](https://github.com/WDGPH/VaxLink/blob/main/LICENSE)
