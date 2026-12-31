# Thread Inbox

A BB sidebar for following work across projects. Pick **Thread Inbox** in **Settings → Appearance → Thread list**. Changing the provider leaves your projects, sections, pins and archive intact.

- **Waiting** includes questions, approvals, failures, pending starts, unavailable hosts and queued work on idle threads.
- **Active** includes starting, running and stopping turns, provisioning, workflows and background work.
- **Finished** holds the remaining idle threads. A finished turn can still need review.

Pinned threads come first within each group, then the most recent status changes. Hover a title to see its project. Search by title or project. Select a group heading to collapse or expand it. The ellipsis and context menu open BB’s thread actions.

## Project badges

With **Project Badges** enabled, each thread title in the inbox and archive is preceded by its project’s coloured icon or automatic initials. Change colours and icons in **Project Badges** in BB navigation. Keep **Thread Inbox** selected as the thread list. If Project Badges is disabled, titles use the full available space.

## Projects

Choose **New thread** (the speech bubble with a plus) in BB’s sidebar footer. BB controls the order and may put the action under **More** when space is limited. The footer stays outside the scrolling list. On phones, tapping the icon closes the drawer. The composer starts in the current project or the project whose archive you opened. You can change projects before sending.

Use **⌘N** on the Mac desktop to open BB’s composer, then choose the project in the composer. To pick first, click **Projects**, type a name, and press Enter. Use ↑ and ↓ to change the selection. Escape closes the picker. The current project comes first.

Click the archive icon alongside a project to browse its archive, or choose **All archived threads**. Use the back arrow to return to the inbox. BB loads archived threads in pages across all projects. Search and project filters apply to loaded pages. Choose **Load older threads** for more.

This plugin uses BB’s live data and performs no background writes. Search, archive selection and collapsed groups are local to the mounted sidebar. It provides an alternative to the Project Badges sidebar. Only one thread list can be active at once.

## Development

From the repository root run `./install-plugins.sh thread-inbox`. Inside this directory run `npm test`, `npm run typecheck` and `bb plugin build`.
