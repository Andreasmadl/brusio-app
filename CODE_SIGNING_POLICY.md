# Code signing policy

Windows releases of Brusio are built by GitHub Actions from the source code in this repository
(workflow `.github/workflows/desktop.yml`, triggered by tags `desktop-vX.Y.Z`).

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by
[SignPath Foundation](https://signpath.org/) — *requested, pending approval*.

## Team roles

| Role | Members |
|---|---|
| Committers and reviewers | [Andreasmadl](https://github.com/Andreasmadl) |
| Approvers | [Andreasmadl](https://github.com/Andreasmadl) |

All changes from people who are not committers are reviewed before merging. Every signing request is approved
manually by an approver. All team members use multi-factor authentication on GitHub and SignPath.

## What is signed

Only binaries built from this repository: the Brusio desktop app (`brusio.exe`) and its NSIS installer.
Product name and version are set in `apps/desktop/src-tauri/tauri.conf.json`.

## Privacy

See [PRIVACY.md](PRIVACY.md). This program will not transfer any information to other networked systems unless
specifically requested by the user or the person installing or operating it: it only connects to the Brusio server
chosen by its operator.
