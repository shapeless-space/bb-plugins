# Audio Player

Play audio from your laptop in BB chat on a phone or desktop. The plugin uses BB's existing connection and a compact player. Select **…** for the full filename and native browser controls. It starts downloading when you press play and supports seeking.

Install from the repository root with `./install-plugins.sh audio-player`. Refresh the chat on your phone. New agent sessions receive the formatting instructions automatically. In an existing session, ask the agent to include a player like this on its own line.

```markdown
::audio{file="exports/take 1.mp3"}
```

For older assistant replies with ordinary Markdown links, choose **Show audio player** from the message actions. The controls appear above the reply. Links can include parentheses and Markdown titles. In a reply with both players and links, the action adds only the tracks without players.

Keep the laptop online and the audio in the thread's current workspace. Hidden paths, outside symlinks and external URLs are excluded. The streaming endpoint uses BB's local authentication settings. It accepts a thread ID and an audio path, never a client-supplied workspace root or host.

MP3 and AAC in M4A are good choices for phones. WAV, FLAC, AAC, Ogg, Opus, WebM and AIFF depend on browser codec support. Files are served unchanged. When BB removes the playing message from the rendered chat, the controls move under the chat header and playback continues. Returning to the message restores the controls. Starting another track pauses the previous one.

The player checks the file version when it appears. If a file changes, further requests for the old version fail. Tap **Reload audio** and then **Play** to hear the new version.

Run `npm test`, `npm run typecheck` and `bb plugin build` in this directory. Run `npm run test:browser` with Google Chrome installed to exercise row recycling and replacement files. The included demo.mp3 is a short synthetic speech sample.
