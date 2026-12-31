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
Finished means the main agent is idle. The count beside the layers icon includes running
background commands, agents and workflows. They do not change the section.
Each status groups threads by project A–Z. Collapse projects independently in each status.
Pins come first within a project, followed by recent status changes. Archives
stay newest first. Search matches titles and project names in expanded groups.

Projects opens the picker. Type, use the arrows, then press Enter to compose.
On Mac desktop ⌘N opens BB's own composer with its project selector.
Use the archive icon next to a project or All archived threads. The archive
loads in pages across projects. Load older threads to extend the search.

Enable Project Badges for coloured icons before project names in group headings. Thread rows and archives have no project icons.
Change them from the Project Badges navigation page. Keep Thread Inbox selected
as the thread list to retain the status groups.

New thread in the sidebar footer opens the composer in the current project or
the project whose archive is open. BB controls the footer order and may put
the button under More. The action also closes the phone drawer.
