# Project Badges

Open **Project Badges** from BB’s navigation, choose a project, pick automatic initials or one of 71 [Lucide](https://lucide.dev/) icons, then **Save changes**. Choose a swatch or a custom colour. Uncheck **Use the project colour for threads** to give all the project’s threads a separate accent. Reset restores automatic settings immediately.

Initials follow renames. The first two words supply one letter each, including camel case (HomeKit → HK). A single word uses its first two characters (music → MU). One-letter names keep that letter. Names with no letters or digits show a question mark. Default colours are stable by project ID. Saved choices live in BB’s plugin storage and sync across connected clients.

## Sidebar

With **Thread Inbox** 0.2 or later selected, an 18 px badge appears before the project name in each status section. Thread Inbox 0.1 shows the badge before each thread. A separate thread colour appears as an outline. Changes apply live. Keep Thread Inbox selected to retain its status groups and archive.

- **Settings → Appearance → Thread list → Project Badges** shows collapsible groups, sorted by project name. Pinned threads come first within each group, then recent activity. The plus button opens a new thread in that project. BB’s automatic provider choice may select this list on installation.
- This list shows active threads in a flat group per project. For BB’s usual nesting, custom sections, drag ordering or archived view, choose **Thread list** from BB instead. Enable **Organize → Rows → Metadata** there for compact coloured project badges. BB does not expose the standard project header icon to plugins.

## Development

From the repository root run `./install-plugins.sh project-badges`. Inside this folder run `npm test`, `npm run typecheck` and `bb plugin build`. Uses experimental sidebar APIs. See [Lucide licence](LUCIDE-LICENSE) and [TanStack licence](TANSTACK-LICENSE).
