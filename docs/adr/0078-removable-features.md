# Removable features

A fork can delete an optional feature with one command, `pnpm run feature:remove <name>`. [`features.json`](../../features.json) lists the features and the files each one owns. Workspace export is the only one so far.

A feature cannot be one folder with one registration. The web app, the API worker, the background worker, the database and the infrastructure are separate builds, and permissions, audit events, retention and bindings are closed types checked across all of them. So a feature has its own files, and its lines in shared files sit between comments:

```ts
// #region feature:exports
'workspace-exports': 'rest_write',
// #endregion feature:exports
```

The command deletes the files and the regions. It plans the whole change first and refuses a dirty tree, an unknown feature, a listed path that matches nothing, or a malformed region.

CI removes every listed feature from a clean checkout and runs all checks and the build on the result. A reference added outside the files and regions fails that job.

The cost is noise: workspace export has regions in about 70 shared files. A plugin registry would hide the lines, but it would replace the exhaustive types that catch a missing permission, label or binding today. Splitting a feature into its own package would leave the same lines in the same shared files.

Prose is not marked. Documentation that describes the feature is edited by hand.
