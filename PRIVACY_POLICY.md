# Privacy Policy — OGame Nexus

**Last Updated:** November 30, 2026

OGame Nexus ("the Extension") is a browser extension designed to provide analytics, calculators, and dashboard tools for OGame players. We are committed to protecting your privacy and handling all data transparently.

---

## 1. Data Stored Locally on Your Device
By default, **all game data stays strictly on your own device** inside your browser's local storage (`IndexedDB` and `chrome.storage.local`). This includes:
* Empire statistics (planet coordinates, building/research levels, fleet & defense counts, production rates)
* Parsed in-game reports (expeditions, combat reports, debris harvests, espionage reports, lifeform discoveries, and anomaly missions)
* User preferences, UI settings, build queues, and tactical notes

OGame Nexus does **not** collect personal browsing history, passwords, payment details, or session cookies.

---

## 2. Optional Cloud & Third-Party Features (Strictly Opt-In)
No private gameplay data leaves your browser unless you **explicitly enable and trigger** one of the following optional features:

* **Google Drive Backup (`chrome.identity` / Google OAuth):** If you choose to connect Google Drive, OGame Nexus uses the minimal `drive.file` scope to back up and restore your own Nexus JSON export files inside your personal Google Drive. We never access your other Drive files, emails, or contacts.
* **Nexus Cloud Sync — End-to-End Encrypted (`nexus-sync-worker.nexus-overwatch.workers.dev`):** If you opt into Google Sign-In Cloud Sync, synced gameplay data (expeditions, lifeform discoveries, anomalies, combat reports, and debris harvests) is encrypted client-side using **AES-256-GCM** with a key derived from your local `NX-` recovery key before upload. Neither the developer nor Cloudflare can decrypt your game data blobs. We **do not store** your Google email address, real-life name, or profile picture in our cloud database; only a salted hash of your Google account identifier is stored for authentication alongside basic in-game routing metadata (`universe_id`, `player_id`, in-game `player_name`, storage quotas, and sync timestamps).
* **OGame Nexus Overwatch & Personal Vault (`nexus-sync-worker.nexus-overwatch.workers.dev`):** If you opt into an alliance Overwatch network, Personal Vault sync, or Alliance Top/Flop cards, only the specific game statistics, alliance intelligence, or backup payloads you choose to synchronize are transmitted over HTTPS to the Nexus Cloudflare Worker backend.
* **Community Report API Proxy (`ogapi.faw-kes.de`):** Used only when you explicitly parse a shared OGame report API key.
* **Public OGame XML APIs (`*.ogame.gameforge.com/api/*`):** Used to fetch public universe metadata and highscores.

---

## 3. Data Sharing, Selling, and Advertising
* We **never sell, rent, or trade** user data to third parties.
* OGame Nexus does **not** inject third-party advertising, tracking pixels, or analytics telemetry scripts.

---

## 4. Data Retention & Deletion
* **Local Data:** You can clear all local data at any time via the Nexus Data Center or by uninstalling the extension.
* **Cloud Data (Personal Vault / Overwatch / Top/Flop):** You can disconnect or remove your synced presets and webhooks at any time from the extension UI, or request full deletion via our official Discord server.

---

## 5. Contact & Support
For privacy questions or data deletion requests, reach out on the official **OGame Nexus Discord Server**:
* Discord: https://discord.gg/Um4haETTYp
* Source Code: https://github.com/uppermosteNdev/OGameNexus
