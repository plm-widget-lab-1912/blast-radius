# Demo-data seeder

One command puts the widget's showcase data into a 3DEXPERIENCE platform, so the live widget tells the same story as Demo mode. It works on cloud or on-premise, on any tenant and at any URL. It is plain Node.js, so there's nothing to install.

```
node seed/seed.mjs --config seed/my-platform.local.json
```

## What it creates

| | |
|---|---|
| 20 engineering items | The Volt E-Bikes set from Demo mode: 3 bikes, a service kit, frames, mounts, drive, battery packs, parts. Each title starts with its code (`BRK-042 Mounting bracket, 2 mm steel`), which is what the widget shows. Part numbers are set where the platform allows it. |
| Product structure | 13 assemblies and 169 instances (40 cells in one pack, 10 screws in one frame...), the same where-used graph as Demo mode |
| 12 documents | Drawings, specs, datasheets, a service manual, each attached to its part |
| 3 derived outputs | BRK-042.stp, BRK-042.pdf and DRV-100.stp: small placeholder files (each says so inside), so no CAD is needed. Registered through the derived-output service where the platform allows it; platforms that take derived outputs only from CAD parts (the cloud does) get a document per file carrying the placeholder, which the widget counts as a derived output |
| Maturity | Items are released bottom-up. The set also has an In Work product, a Frozen mount and an Obsolete bracket, so every ripple rule shows up. |
| 5 Change Actions | Owned by **another user** (configurable), with proposed changes, in Prepare / In Work / In Approval / Complete. These are the collisions the widget finds. |
| Change control | Switched on for released items |

When the run ends, it waits until where-used is indexed and then prints the three demo entry points (`BRK-042`, `CEL-21700`, `SCR-M5-12`) and their ids.

> It writes real data. Use a test tenant or a sandbox collaborative space, not production.

## Set up

1. **Users.** You need one user to own the data. That user needs a role that can release, such as Leader or Owner, in the collaborative space. For collisions owned by "someone else", you also need a second user (Author/Creator is enough) **in the same collaborative space and organization**. You can add more users; any of them can own any Change Action.
2. **Config.** Copy `config.example.json` to `seed/my-platform.local.json`. Files matching `*.local.json` are git-ignored.
   - Cloud: set `platform.dashboardUrl` to your dashboard URL (`https://r…-us1-ifwe.3dexperience.3ds.com`).
   - On-premise: set `platform.spaceUrl` (`https://plm.company.com/3dspace`). 3DPassport is found automatically from 3DSpace's login redirect; set `passportUrl` only if that fails.
   - For each user, set `username` and `collabSpace` (or a full `securityContext`, e.g. `VPLMProjectLeader.Company Name.Common Space`).
3. **Passwords** never go in the file. Set one environment variable per user, `BR_PW_<USERKEY>`, or type the password when asked (the typing is hidden):

   ```powershell
   $env:BR_PW_MAIN = Read-Host -MaskInput; $env:BR_PW_COLLEAGUE = Read-Host -MaskInput   # PowerShell 7
   ```
   ```bash
   read -rs BR_PW_MAIN && export BR_PW_MAIN                                               # bash
   ```
4. Check the setup without writing anything:

   ```
   node seed/seed.mjs -c seed/my-platform.local.json --dry-run
   ```
   This signs every user in and shows which role and collaborative space each one will use. It also prints the plan: what will be created and who owns each Change Action.

## Run

| | |
|---|---|
| `--mode reuse` (default) | Keeps one set, tag `DEMO`. The first run creates it. Later runs check it and only add what's missing: deleted items or instances, a Change Action someone closed or deleted, a state that's behind. Run it before every demo; if nothing is missing, it writes nothing. |
| `--mode fresh` | A brand-new set with a new tag every run (`BR261219-1730`), so it never touches earlier sets. Use `--tag` to name it. |
| `--ca-owner CA-00431=alice` | Who owns which Change Action, overriding the config. `all=alice` changes the default owner. Repeat the flag for more. |
| `--reset-demo-cas` | Reuse mode: cancels other open Change Actions on the set's items, such as ones made with the widget's *Create Change Action* button in an earlier demo. Without the flag they are only listed. |
| `--no-docs`, `--no-derived`, `--no-change-control`, `--max-instances 5`, `--no-wait` | Leave parts out, or make a lighter set |

The seeder remembers what it created in `seed/.state/<host>.json`, one entry per tag. If that file is lost, reuse mode finds the set again by searching for its tag. Each run also writes a report (ids, states, owners, fallbacks) to `seed/out/`.

## Fallbacks

Platforms differ by release, data model and admin settings. When one refuses something, the seeder works around it and the summary says what changed for the demo:

| If the platform refuses... | the seeder... | Effect on the demo |
|---|---|---|
| Part numbers (no Enterprise Item Numbering) | creates the items without one | none: the code is in the title |
| Part numbers already taken | uses `BRK-042-<tag>` | none |
| Documents, or one link type | tries `PLMDocConnection`, then `Reference Document`, then skips documents | lower document counts and a slightly lower risk score |
| Derived outputs (no derived-output service, no document service, or a released part refuses every link type) | stops adding them and says which file it stopped at | up to 3 fewer documents counted |
| Releasing an item | leaves it at the last state reached and names the rule that blocked it | that item's ripple action changes |
| Moving Change Actions through their lifecycle over REST | leaves them in Prepare. Move them by hand in the Change Action app, then run reuse again | those collisions show as medium instead of high |
| Completing a Change Action | cancels it | none: the widget ignores Complete and Cancelled alike |
| Change control | skips it | none: collisions are also found from the Change Actions |
| Where-used not indexed yet | stops waiting after `waitForIndexMinutes` | wait a few minutes, or run reuse again to check |

## Sign-in notes

- **SSO or two-factor sign-in:** password sign-in can't work. Use a 3DPassport batch service (`"auth": "batch"`, `serviceName`, secret in `BR_SERVICE_SECRET`). This is mostly on-premise; ask your admin. On cloud, use a test account without SSO.
- **Corporate certificate authority:** run with `NODE_EXTRA_CA_CERTS=/path/to/ca.pem` (or `NODE_USE_SYSTEM_CA=1` on recent Node). `platform.insecureTls` turns certificate checks off; use it only as a last resort.
- **Proxy:** Node's `fetch` ignores `HTTPS_PROXY` unless you set `NODE_USE_ENV_PROXY=1`. That needs Node 22.21+ or 24+.
- Change Actions are created **by** their owner. That's why each owner signs in, and why the owner must see the items (same collaborative space and organization).

## How it's tested

`test/seed.e2e.test.mjs` runs the seeder against `test/mock-3dx.mjs`, a fake platform: 3DPassport CAS, 3DCompass and 3DSpace, with responses shaped like Dassault's OpenAPI specs. The tests then point the widget's own live adapter at the seeded data and check that where-used, collisions, ripple actions, document counts and the risk score match Demo mode for all three scenarios. Other tests switch on stricter platform behaviour to check every fallback: no CA lifecycle over REST, no part numbers, no documents, the other PATCH form, 401 instead of a redirect, index lag. Two more cover batch sign-in and the error messages.

The real platform is the final test. Start with `--dry-run`, then run reuse on a sandbox.
