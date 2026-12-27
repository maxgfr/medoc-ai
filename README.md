# Medoc

Scan a medicine box, read its official leaflet, keep your medicine cabinet and treatments, and ask an AI about them. It is a PWA that runs in your browser and works offline. You bring your own model. Your cabinet, treatments and history are stored in your browser, and also, encrypted, on a storage of your own if you set one up; what you ask the AI goes to the provider you choose ([what leaves your device](#what-leaves-your-device)).

[![Demo: a box of ibuprofen is scanned, a question about aspirin is answered from its official leaflet with the sources, and the box goes to the cabinet with its expiry date](docs/demo.webp)](https://medoc-ai.maxgfr.fr/)

**→ [medoc-ai.maxgfr.fr](https://medoc-ai.maxgfr.fr/)** · French and English · successor of [medoc](https://github.com/maxgfr/medoc)

> Not a medical device. The information comes from public databases and may be incomplete or out of date. AI answers can be wrong. Ask your doctor or pharmacist.

## What it does

- **Scan**: the camera reads the GS1 DataMatrix on the box (pack code, expiry, lot and serial number), the German IFA DataMatrix (PZN, lot, expiry, serial), or an EAN/UPC/PZN barcode. You can also type a code. A box is looked up in every country. When a code can be several medicines, or a picture shows two boxes, you pick. With a photo, the app looks for a code first; if there is none, your model reads the box and you pick the medicine among the matches.
- **Search**: in every country at once by default, or in one country (picked on the search page or in Settings).
- **Medicine page**: active substances, packs with price and reimbursement, prescription conditions, HAS assessment, generic group, shortages and ANSM safety information, and the official documents (leaflet, SmPC, EPAR, DailyMed…).
- **Leaflet in the app**: the leaflet and SmPC text, split into sections. France uses text scraped by the Action; the US uses openFDA labels fetched live.
- **Cabinet**: each box with its lot and expiry date, read from the DataMatrix, and its quantity. Filters show expired boxes, boxes expiring within 30 days, boxes with an alert, and used-up boxes.
- **Treatments**: doses, days and dates, a _Today_ screen to record each dose, and adherence. A new treatment starts with its next dose, which the form names; you can choose another day. Reminders come as notifications while the app is open (one per dose, over midnight and the change of hour), plus an **`.ics` export with alarms**: a serverless web app cannot ring when it is closed, but your phone's calendar can.
- **Alerts**: shortages, supply tensions, discontinuations and safety information that concern your boxes and treatments, plus expiry alerts.
- **Family profiles**: each person has their own cabinet and treatments, all on one device. You can back everything up and restore it as JSON; a restore can be undone.
- **Several devices, optional**: your data can also be kept, encrypted, on [a storage of your own](#a-storage-of-your-own), and shared by your devices.
- **AI (BYOK, through [llm-connect](https://github.com/maxgfr/llm-models/tree/main/packages/llm-connect))**: a plain-language summary of the leaflet, questions answered from the leaflet and the SmPC, and the interactions between a person's medicines (SmPC sections 4.3 and 4.5).
  - Answers to questions stream in Markdown and can be stopped.
  - Every answer cites the sections it relies on; a citation opens that section of the leaflet, and a citation of a section the model was not given is dropped.
  - You can use OpenAI, Anthropic, Google, Mistral, any OpenAI-compatible provider, or a local server (Ollama, LM Studio).
- **Status**: the app says whether it is the latest version (and offers the new one when there is one) and whether each country's data is current, on the home screen, in More and in Settings.

## What leaves your device

There is no server of ours and no analytics. Profiles, boxes, treatments and recorded doses are kept in your browser (IndexedDB). They are not sent, unless you set up a storage of your own: they are then encrypted first. These are sent:

| When you…                                                    | What is sent                                                                                                              | To                     |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| summarize a leaflet                                          | the medicine's name and the text of its documents                                                                         | your AI provider       |
| ask a question                                               | the question, the last four questions and answers of that conversation, the medicine's name and the text of its documents | your AI provider       |
| check interactions                                           | the names of the medicines compared (not whose they are) and the text of their documents                                  | your AI provider       |
| have a photo of a box read by the AI                         | the photo, made smaller. A photo in which the app finds a barcode is read on your device and not sent                     | your AI provider       |
| submit a search that covers the United States                | the words searched, or the name read on a photo                                                                           | openFDA                |
| open a US leaflet, or scan a US pack the index does not have | the reference of the label, or the pack code                                                                              | openFDA                |
| set up or use the AI                                         | nothing about you: the list of models is downloaded                                                                       | models.dev, OpenRouter |
| set up a storage of your own                                 | your profiles, boxes, treatments and recorded doses, encrypted on your device with a key the storage does not have        | that storage           |

Every AI call goes straight from your browser with your key, and falls under your provider's terms. With a model that runs on your own computer (Ollama, LM Studio), it stays there. The medicine index itself is downloaded from this site, on GitHub Pages.

### A storage of your own

It is off until you set it up in _Settings → Your data_: until then, nothing of it runs and nothing is sent, and the encryption is only downloaded when you use it. The storage is GitHub, GitLab, Codeberg, S3, WebDAV, or a folder of yours, synced by Google Drive or iCloud for example. [localkeep](https://github.com/maxgfr/localkeep) encrypts everything on the device, and your other devices join with a setup code.
- **Synced**: profiles, boxes, treatments and recorded doses.
- **Never synced**: the AI settings and its key, the AI's answers, the medicine data, the profile and country in use, the reminders, and what a restore replaced.
- **What the storage can see**: that it holds a file of this app, its size and when it changes. Whoever has the setup code (and, for a folder, can open it) can read and change everything: keep it like a password. If you lose it, and every device, nobody can open the copy.
- **Two devices**: changes to different fields are both kept. When both changed the same one, one version is shown and the other is set aside in the panel. A dose recorded as taken on one device is taken. A person or a treatment deleted on one device stays when another one changed something of theirs meanwhile. What you are writing in something deleted elsewhere stays on screen, and saving it puts it back.
- **Delete everything** acts on this device only: the copy on your storage stays there until you delete it.

## Countries and data

| Country           | Source                                                                                                                                                                                                                                                                                                            | Licence                                                                                     | In the index                                                                                                                     | Leaflet text                                                                                |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 🇫🇷 France         | [Base de données publique des médicaments](https://base-donnees-publique.medicaments.gouv.fr/telechargement) (ANSM, HAS, UNCAM) + [EMA](https://www.ema.europa.eu/en/medicines/download-medicine-data) EPAR links                                                                                                 | Free reuse ([conditions](https://base-donnees-publique.medicaments.gouv.fr/telechargement)) | ~15,900 specialties, ~41,800 CIP13/CIP7 codes, shortages, safety information, MITM                                               | Scraped from each specialty's BDPM page, a few thousand per day                             |
| 🇩🇪 Germany        | BfArM [shortage database](https://anwendungen.pharmnet-bund.de/lieferengpassmeldungen/faces/public/meldungen.xhtml) and [PZN lists](https://www.bfarm.de/DE/Arzneimittel/Arzneimittelinformationen/Lieferengpaesse/ALBVVG/_node.html) (§ 35 Abs. 5a and § 129 Abs. 2b SGB V) + EMA centrally authorised medicines | Official notices and openly published data                                                  | **Partial**: ~1,400 products by PZN (children's and urgency lists, shortages), ~1,400 EU-authorised medicines, current shortages | EMA's therapeutic indication; links to the German product information (EMA) and Gelbe Liste |
| 🇺🇸 United States  | [openFDA](https://open.fda.gov/) NDC directory                                                                                                                                                                                                                                                                    | Public domain                                                                               | ~114,500 products, ~215,000 package NDCs                                                                                         | Live from openFDA (`drug/label`), linked to DailyMed                                        |
| 🇬🇧 United Kingdom | [NHSBSA dm+d](https://www.nhsbsa.nhs.uk/pharmacies-gp-practices-and-appliance-contractors/nhs-dictionary-medicines-and-devices-dmd) via TRUD                                                                                                                                                                      | Open Government Licence v3.0                                                                | AMPs and their GTINs                                                                                                             | None (links to MHRA Products and EMC)                                                       |

Germany's full register cannot be published: BfArM's AMIce terms forbid copying and redistributing it, and the IFA sells PZN data. The German index is therefore built from what is openly published, and a scanned PZN outside it links to a lookup on Gelbe Liste.

The **GitHub Action** (`.github/workflows/pages.yml`) builds the index twice a day and publishes it with the app. You can also **build it in the browser**: in _Settings → Medicine data_, select the BDPM `.txt` files (or a dm+d zip). The same parsers run in a worker, and the result replaces the published index on that device.

### Keeping the data current

- **Every source is downloaded again on every run**, twice a day. French leaflets are re-read from the BDPM every 2 days for marketed medicines and every 7 days for the others. Leaflets of withdrawn specialties are deleted. US labels are always read live.
- **A broken source never replaces good data.** If a download fails, or a new index loses more than 15% of its medicines (a truncated file), the previous index stays published and is marked stale. The run then fails, so GitHub sends a notification. The app shows the date of each index, and a banner when one is more than 26 hours old (two missed updates).
- **Nothing is published without an audit.** `bun run audit` (`indexer/audit.ts`) checks every file before deployment. It verifies:
  - every record against its schema, in the shard it belongs to;
  - unique ids;
  - every pack code resolving to a medicine that has it, and back;
  - alerts, the search index and every leaflet file;
  - counts against the manifest;
  - canary codes that must always resolve.

  An error stops the run before anything is saved or deployed, so the live site keeps its last sound index.
- **The live site is checked after each deployment.** `bun run verify-live` reads the site as visitors get it: the app version, every country's index, the canary codes and a leaflet must be the ones just built.
- **The app reads the latest published files.** Every read revalidates with the server; the service worker answers only when offline. An installed app checks for a new index when it comes back to the foreground, at most every 30 minutes, and every 6 hours while it stays open. It compares its own build with the published `version.json` the same way, and offers the new version as soon as there is one.
- **Nothing is lost if the Actions cache goes.** After each audited run, the index and the leaflet state are backed up in the `data` branch, as one commit replaced each time. They are restored from it when the cache is gone.
- **The schedule stays on.** Each scheduled run re-enables the workflow, which GitHub otherwise disables after 60 days without activity.
- **Every failure fails the run**, so GitHub sends a notification: a source, the audit, the deployment or the live check.

The UK needs a free [TRUD](https://isd.digital.nhs.uk/trud) account subscribed to the dm+d items. Its API key goes in the `TRUD_API_KEY` repository secret. Without it, the UK is skipped.

### Published files (`data/<country>/`)

| File                 | Content                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------ |
| `manifest.json`      | version, date, sources, counts, attribution                                                      |
| `search.json`        | compact search index (MiniSearch). Not published for the US, where names are searched on openFDA |
| `codes/<00-ff>.json` | pack code → medicine id, in 256 shards                                                           |
| `meds/<00-ff>.json`  | medicine records, in 256 shards                                                                  |
| `alerts.json`        | shortages and safety information                                                                 |
| `docs/<id>.json.gz`  | leaflet and SmPC sections (France)                                                               |

## Adding a country

1. `shared/countries/<cc>/parse.ts`: pure parsers from the source files to `Medicine` records and a `code → id` map (`shared/schema.ts`), with tests on real extracts.
2. `indexer/countries/<cc>.ts`: download the source and return a `CountryIndex`, then register it in `indexer/run.ts`.
3. Add `<cc>` to `COUNTRIES` in `shared/schema.ts`.
4. `src/countries/<cc>.ts`: which barcode keys the country's packs carry, and where its leaflet text comes from. Then register it in `src/countries/registry.ts`.
5. Add the country's name to `src/i18n/en.ts` and `fr.ts`.

## Development

The `data` branch holds the index backup (several hundred MB). Clone without it:

```bash
git clone --single-branch https://github.com/maxgfr/medoc-ai.git
# or, in an existing clone: git config remote.origin.fetch '+refs/heads/main:refs/remotes/origin/main'
bun install
bun run index --country fr --docs-limit 50   # builds public/data/fr (add us, uk or all)
bun run dev
bun run test          # unit tests (parsers, GS1, schedule, .ics, alerts, i18n, AI with a mock model)
bun run test:e2e      # Playwright, on a fixture index
bun run audit         # checks public/data as the Action does before deploying
bun run verify-live   # checks that the live site serves the build in dist/
bun run typecheck && bun run lint
```

Stack:
- **Runtime and build**: Bun, Vite, React, Tailwind, `vite-plugin-pwa`.
- **Data and search**: `idb`, MiniSearch.
- **Sync, optional**: `localkeep` (`src/sync`).
- **Scanning**: `barcode-detector` with `zxing-wasm`. The wasm ships with the app.
- **AI**: AI SDK with `llm-connect` and `llm-models`.

## License

MIT. Data from the sources above, under their own licences.
