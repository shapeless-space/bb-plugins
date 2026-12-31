# Thread Inbox

A BB sidebar for following work across projects. Pick **Thread Inbox** in **Settings → Appearance → Thread list**. Changing the provider leaves your projects, sections, pins and archive intact.

- **Waiting** includes questions, approvals, failures, pending starts, unavailable hosts and queued work on idle threads.
- **Finished** holds the remaining idle threads. A finished turn can still need review.
- **Active** includes starting, running and stopping agent turns and provisioning. A blue activity icon marks a running agent.

The number beside the **layers icon** counts running background commands, agents and workflows. Hover over the count for a breakdown. An idle agent can appear under Finished while a download continues.

Each status lists projects A–Z. Select a project heading to collapse it in that section only. Each project’s pinned threads come first, followed by its most recent status changes. Archives stay newest first. Hover a title to see its project. Search by title or project. Select a status heading to collapse or expand the whole section. On desktop, hover over a thread or focus it with Tab to reveal its actions (…) in place of the time. When you hold the shortcut modifier, the thread number stays visible beside the menu. On touchscreens, the menu stays visible. You can also right-click a thread to open BB’s context menu.

## Project badges

With **Project Badges** enabled, the project’s coloured icon or automatic initials appear before its name in each group heading. Change colours and icons in **Project Badges** in BB navigation. Keep **Thread Inbox** selected as the thread list. Without Project Badges, headings show a folder. Thread rows and archives have no project icons.

## Inbox controls

Use the sliders at the top or **Jump → Thread size** to choose **Compact** (default) or **Comfortable**. The browser remembers the choice locally when storage is available. On phones, titles can wrap to two lines. BB controls the drawer width and its own footer.

The shortcut bar stays at the bottom of the list.

- **Jump** expands a status and its projects and scrolls to them.
- **Search** finds threads by title or project, including threads in collapsed groups. The groups stay as you left them.
- **Projects** opens the project picker. The current destination comes first. On phones, tap the search field to open the keyboard. On desktop, start typing immediately. Use ↑ and ↓ to select a result, Enter to open it and Escape to close the picker.
- **New** opens the composer for the current project or the project whose archive is open. Check the project name under New. On Mac, ⌘N still opens BB’s composer.

Choose **Archive** beside a project or **All archived threads**. BB loads the archive in pages. Browse with **Load older threads**, or enter an archive search to check older pages automatically. **Stop** prevents further page requests. **Inbox** returns to your previous scroll position. Project settings are available from the sliders.

Thread Inbox uses BB’s live data. Selecting a thread or project closes the phone drawer. It never submits a message. Only one thread list provider can be active at once.

## Development

From the repository root run `./install-plugins.sh thread-inbox`. Inside this directory run `npm test`, `npm run typecheck` and `bb plugin build`. With Google Chrome installed, `npm run test:browser` builds the plugin and runs the suite with additional checks for shortcut visibility, touch target sizes, toolbar spacing and project names across sidebar widths.
