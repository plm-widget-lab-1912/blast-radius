# Blast Radius: change impact analysis widget for 3DEXPERIENCE

Drop an Engineering Item on the widget. It walks **where-used** up to every top-level product, works out what must be revised (form-fit-function rules), finds **collisions with open Change Actions**, lists the drawings, documents and derived outputs that go stale, scores the risk, and drafts the **Change Action** with every proposed change filled in.

Vue 3, no build step, no npm needed to run. Two data sources behind one interface:

- **Live**: 3DSpace web services through `DS/WAFData` (R2023x and later).
- **Demo**: a built-in e-bike portfolio (Volt E-Bikes) with open CAs to collide with. It runs anywhere, with no platform access. Every demo call is written to the API trace with the real endpoint it stands for.

---

## Run it

### 1. Standalone (no platform)
Open `dist/blast-radius-standalone.html` in any browser. Everything is inlined, so it also works from an email attachment or a USB stick.

### 2. In 3DDashboard with Run Your App
1. Put this folder on an **https** web server (keep `widget.html`, `vendor/`, `src/` together).
2. In 3DDashboard, add **Run Your App** and paste `https://<host>/<path>/widget.html`.

> **Important (verified on a 2026x cloud tenant):** 3DDashboard fetches `widget.html` **on its server**, not in your browser. The URL must be reachable from the dashboard server, so `localhost` won't work. After that, the browser loads `vendor/` and `src/` directly from the same folder.

Where to host:
- **On-premise (R2023x):** any internal https server the 3DDashboard server can reach: IIS, nginx, Apache, or a static folder in the Tomcat that serves 3DDashboard/3DSpace. Ask your admin which is allowed.
- **Cloud tenant / personal:** GitHub Pages works (public repo), e.g. `https://<user>.github.io/blast-radius/widget.html`.

For a permanent widget, an admin can register the URL as an additional app in Platform Management.

### 3. Data source
Widget preference **Data source**:
- `Automatic` (default): uses 3DSpace if the platform has it, otherwise the demo data, with a banner saying why.
- `3DSpace only`
- `Demo data`

The other preferences are where-used depth, revision policy, and how many recent CAs to scan for collisions.

### 4. Demo data on a real platform
`node seed/seed.mjs --config <your config>` creates the same Volt E-Bikes set on any 3DEXPERIENCE platform, cloud or on-premise. It covers items, structure, documents and maturity, plus Change Actions owned by another user. Re-run it in `reuse` mode before every demo, or use `fresh` for a new tagged set. Setup, options and the fallback for each refusal are in [seed/README.md](seed/README.md).

---

## Demo script (about 5 minutes)

1. **The "one-bolt fix"** (BRK-042): 12 items, 3 bikes plus a service kit, risk 88. Three collisions, one of them on the bracket itself (CA-00431, In Work).
2. Click **MNT-100** and choose **Stop the ripple here**. The frames drop to Review and risk falls. This shows that the interchangeability decision is where the engineering judgment lives.
3. Toggle **Interchangeable**: only the bracket changes (risk 53).
4. **Policy: New part no.**: purple NEW P/N up to the stop point, which takes a plain revision.
5. **Create Change Action**: the title, description (generated impact report), severity and 10 proposed changes are filled in, each with its dslc target. Create it, then **Analyse again**. Every item now collides with *your* CA, which is exactly what the next engineer will see.
6. Open the **API trace** to show the web service behind each step.
7. Drag something from another app onto the widget (3DXContent through `DS/DataDragAndDrop`).

---

## How it is built

```
widget.html              UWA widget: metas, preferences, ES5 bootstrap that loads the rest
vendor/vue.global.prod.js   Vue 3.5 (local copy, so no CDN is needed on-prem)
src/br-core.js           namespace, maturity/CA state rules, async pool
src/br-engine.js         PURE impact engine: collect, layout, ripple, summary, report, CSV
src/br-demo-data.js      Volt E-Bikes dataset
src/br-adapter-demo.js   demo adapter (same interface as live)
src/br-adapter-3dspace.js   live adapter: 3DSpace web services through WAFData
src/br-platform.js       the ONLY file that touches the platform (widget, Compass, WAFData, PlatformAPI, DnD)
src/br-ui.js             Vue components (string templates, no SFC build)
src/br-main.js           BlastRadius.boot(widget)
src/br-styles.css        styles (all class names prefixed, see "Lessons")
test/engine.test.js      11 unit tests for the engine (node --test)
test/ui.smoke.js         mounts the whole UI in jsdom and clicks through it
tools/build.mjs          makes dist/ (minified bundle + standalone HTML)
```

Layers: **platform** (environment) → **adapter** (data) → **engine** (rules, no I/O) → **UI** (Vue). To support a new data source, write an adapter with these methods: `init, search, getItems, getParents, getChangeControl, getChangeActions, getDocuments, createChangeAction, resolveDrop, dragPayload`.

### Ripple rules (`src/br-engine.js → E.ripple`)
- **Interchangeable** change: the item gets a new revision; parents keep using it (shown as Review).
- **Not interchangeable**: every parent must take the new item. That update climbs until a **stop point** (interchangeability restored at that level) or the top.
- Per maturity: Released items are revised (or get a new P/N, depending on policy); In Work and Private items are modified in place; Frozen items are modified after a demote; Obsolete items are blocked.
- Collisions: CAs in *In Work / In Approval / Approved* count as active (high); *Prepare* counts as draft (medium); *Complete / Cancelled* are ignored.

### Live API map
Checked against Dassault's current OpenAPI specs (dseng v1, dslc Change Action v1, dsdo v1, dsdoc v1) and their .NET SDK. It is tested end to end against a mock platform built from those specs (`test/mock-3dx.mjs`). It has **not** run against a real R2023x 3DSpace yet; the cloud tenant used for testing has no 3DSpace. Details can differ on your fix pack, so see the checklist below.

| Step | Call |
|---|---|
| Find 3DSpace | `i3DXCompassServices.getServiceUrl('3DSpace')` |
| CSRF token | `GET /resources/v1/application/CSRF` |
| Security contexts | `GET /resources/modeler/pno/person?current=true&select=collabspaces` |
| Search | `GET /resources/v1/modeler/dseng/dseng:EngItem/search?$searchStr=…&$mask=dsmveng:EngItemMask.Details` |
| Item details | `POST /resources/v1/modeler/dseng/dseng:EngItem/bulkfetch?$mask=…Details` (falls back to GET per item) |
| **Where-used** | `POST /resources/v1/modeler/dseng/dseng:EngItem/locate` with `{referencedObjects:[{source,type,identifier,relativePath}]}`; parents come back in `member[].dseng:EngInstance.member[].parentObject` (paged with `$nextPage`) |
| CAs controlling an item | `GET /resources/v1/modeler/dseng/dseng:EngItem/{id}/dslc:changeControl` → `Controlling Changes` |
| Collision scan | `GET /resources/v1/modeler/dslc/changeaction/search?$top=N`, then `GET …/changeaction/{id}?$fields=proposedChanges` (cached 5 min) |
| CA details | `GET /resources/v1/modeler/dslc/changeaction/{id}?$fields=members` |
| Derived outputs | `POST /resources/v1/modeler/dsdo/dsdo:DerivedOutputs/Locate` |
| Attached documents | `GET /resources/v1/modeler/documents/parentId/{id}?parentRelName=PLMDocConnection` (falls back to `Reference Document`; the first that answers is kept) |
| Create CA | `POST /resources/v1/modeler/dslc/changeaction` `{title, description, severity}` |
| Add proposed changes | `PATCH /resources/v1/modeler/dslc/changeaction/{id}` `{cestamp, add:[{proposedChanges:[{where, target, why, whats:[{what:'Modify'}]}]}]}` (max 150 per call) |

Targets: Revise → `NewVersion`, New P/N → `NewBranch` (+ `duplicationString`), Modify → `CurrentVersion`.

**Check on your first live run (open the API trace):**
- `dslc:changeControl` may not exist on older R2023x fix packs. The collision scan of recent CAs still works without it.
- The spec types `add` as an array; some releases want an object. The adapter tries the array form, then retries with the object on HTTP 400.
- Documents: live mode shows derived outputs (dsdo) plus documents attached to the item (dsdoc). Which link type your data model uses (`PLMDocConnection` or `Reference Document`) shows up in the trace.
- Labels: platforms autoname items (`prd-…`). The widget shows the part number if the mask returns one. Otherwise it uses the title, splitting a leading code (`BRK-042 Mounting bracket`) into label and subtitle.
- Creating a CA needs a role with Change Action authoring. Use a **test** environment, not production.

---

## Lessons from running it inside a real 3DDashboard

1. **UIKIT has global class names.** The widget frame loads Dassault's UIKIT CSS with rules like `.alert { visibility: hidden; height: 1px }`, `.primary { color: #005686 !important }`, and `.info` / `.error { color: … !important }`. A card with `class="alert"` simply disappeared, and the main button's text turned blue on blue. **Prefix every class** (`br-`, `is-`, `kind-`).
2. **The dashboard fetches `widget.html` server-side** and serves it from its own origin (`/api/widget/frame?uwaUrl=…`), so the widget runs same-origin with 3DDashboard. Hosting must be reachable by the server.
3. **Inline widget scripts are re-minified by the server.** Keep the inline bootstrap plain ES5 inside `//<![CDATA[ … //]]>` and load modern code as external files.
4. Use `widget.uwaUrl` to find your own folder (`window.location` is the dashboard's frame URL).
5. `widget.setTitle`, `widget.addEvent('onSearch')` (dashboard search bar) and `DS/DataDragAndDrop` all worked as expected. So did `PlatformAPI.getUser()`, which supplies the real user name.

---

## Develop

```
npm install            # only for tests/build (jsdom, esbuild)
npm test               # engine, seeder end-to-end (mock platform), UI smoke
node tools/build.mjs   # dist/
```

Edit `src/`, then reload the widget. No build is needed to run.
