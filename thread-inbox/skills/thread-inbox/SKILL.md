---
name: thread-inbox
description: Explain the Thread Inbox sidebar, project picker, and archive in BB.
---

Select Thread Inbox in Settings → Appearance → Thread list. Its provider key is
`thread-inbox/inbox`. Check the current choice with
`bb settings ui get sidebar.threadListProvider`. Only one sidebar list can be active.

The sidebar shows Waiting first, Finished next and Active last.
Waiting covers input, pending starts, offline hosts, failures and idle queued
work. Active covers starting, running and stopping turns and provisioning.
Finished means the main agent is idle. A blue activity icon marks a running agent.
The layers icon counts running background commands, agents and workflows.
They do not change the section.
Each status groups threads by project A–Z. Collapse projects independently in each status.
Pins come first within a project, followed by recent status changes. Archives
stay newest first. Search includes collapsed groups without changing their state.

Choose the sliders at the top of the inbox or Jump → Thread size. Compact is
the default. Comfortable increases type size and row height. The choice is
saved locally in the browser when storage is available.

On desktop, hovering over a thread or focusing it with Tab reveals its actions
in place of the time. Holding the shortcut modifier keeps the assigned number
visible beside the menu. Touch layouts keep the actions visible.

The shortcut bar stays above BB's footer. Jump expands a status and its
projects. New opens a composer in the displayed project. A project archive
overrides the current project. On Mac, ⌘N still opens BB’s composer.

Projects opens the picker. On phones, tap the field to start typing. On Mac,
type immediately, use the arrow keys and press Enter to compose. On phones
the drawer closes when opening a thread or composer. Project settings are
available from the sliders.

Use Archive beside a project or All archived threads. Select Load older
threads to browse more pages. Archive queries search older pages automatically.
Stop prevents further page requests. Inbox returns to the prior scroll position.

Enable Project Badges for coloured icons before project names in group headings. Thread rows and archives have no project icons.
Change them from the Project Badges navigation page. Keep Thread Inbox selected
as the thread list to retain the status groups.
