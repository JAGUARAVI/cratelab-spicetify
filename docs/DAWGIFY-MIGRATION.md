# DAWgify rename and data migration

The project, application route and agent surface are now **DAWgify**.

## Renamed surfaces

| Old surface | DAWgify surface |
|---|---|
| GitHub repository `cratelab-spicetify` | `JAGUARAVI/dawgify` |
| npm package / app id `cratelab` | `dawgify` |
| Spicetify route `/cratelab` | `/dawgify` |
| Extension `cratelab-ext.js` | `dawgify-ext.js` |
| MCP server `cratelab-mcp-server.mjs` | `dawgify-mcp-server.mjs` |
| MCP resources `cratelab://…` | `dawgify://…` |
| Producer skill `cratelab-producer` | `dawgify-producer` |
| Session folder `~/CrateLabSessions` | `~/DAWgifySessions` |

## Automatic data migration

- **Sessions:** on first launch, if `~/DAWgifySessions` does not exist and
  `~/CrateLabSessions` does, the old folder is renamed in place. A custom
  session directory from the old config is reused and copied into
  `~/.config/dawgify/session-storage.json`.
- **localStorage:** old brand-prefixed keys are copied into the DAWgify
  namespace once. The old keys remain as a cold backup.
- **IndexedDB:** the library analysis/import database, loop library, video store
  and legacy session database are copied into their DAWgify names before the
  first UI render. Existing target databases are never overwritten.
- **Project JSON:** exports are named `*.dawgify.json`; older `.cratelab.json`
  documents remain loadable as JSON.

The only remaining old identifiers in source are the explicit legacy names in
`src/store/brandMigration.ts` and its migration tests; they are required to find
and copy pre-rename data.
