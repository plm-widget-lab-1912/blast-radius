# Learning path: from an empty widget to Blast Radius

Each lesson is one runnable widget that adds one idea to the previous one.
One address runs all of them, with a lesson picker at the top:

`https://plm-widget-lab-1912.github.io/blast-radius/learn/widget.html`

Register it as an Additional App (Platform Management > Additional Apps > Widget, with this URL).
Run Your App loads it too, but from Lesson 2 on the platform lookups never answer in a Run Your App tile.

Or open a single lesson in a browser, or register a single lesson's URL:

`https://plm-widget-lab-1912.github.io/blast-radius/learn/<lesson>/widget.html`

| Lesson | Adds | Where Blast Radius does it |
|---|---|---|
| 00-hello | The file format, the `widget` object, lifecycle events | `widget.html` |
| 01-preferences | Settings the user changes on the tile | `widget.html`, `br-platform.js` |
| 02-who-and-where | Platform modules: current user, the 3DSpace address | `br-platform.js` |
| 03-first-call | A REST call with your login: security context, item search | `br-adapter-3dspace.js` |
| 04-drag-and-drop | Dropping a part from another app (3DXContent) | `br-platform.js` |
| 05-where-used | Walking parents up to the top-level products; the CSRF token; the shared helper file lib/dx.js | `br-adapter-3dspace.js`, `br-engine.js` |
| 06-collisions | Open Change Actions touching those parts | `br-adapter-3dspace.js` |
| 07-vue | The screen as a Vue app with one reactive store | `br-ui.js` |
| 08-adapters | Same engine, live or demo data | `br-adapter-demo.js`, `br-engine.js` |
| 09-first-write | Creating a Change Action: CSRF token, POST | `br-adapter-3dspace.js` |

After 09, Blast Radius is these pieces plus its rules (ripple, maturity, risk score).
