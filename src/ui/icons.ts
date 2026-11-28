/**
 * Team Relay brand mark declared in package.json `bb.branding.experimental_icons`
 * (the same `assets/icon.svg` as `bb.branding.icon`, unchanged) and referenced
 * as the namespaced `"<pluginId>/<name>"` icon name. BB serves it from
 * `/api/v1/plugins/team-relay/assets/icons/logo.svg` and draws it as a
 * `currentColor` mask, so the mark follows light and dark themes. Other
 * actions use BB's own stock glyphs.
 *
 * The API is experimental: it is pinned by `@get-bb/plugin-sdk` 0.6.157 and
 * `engines.bb >=0.50.1`.
 */
export const TR_ICONS = {
  /** Team Relay brand mark for nav, the Vault tab, panel titles, and "Save to Team Relay". */
  logo: "team-relay/logo",
} as const;
