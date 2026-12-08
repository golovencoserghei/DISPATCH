# Chrome Web Store — Privacy practices tab

Texts to paste into the Developer Dashboard. The store descriptions are in
`description.en.txt` / `description.ru.txt`.

## Single purpose

Dispatch lets an AI agent that the user runs locally (through the Dispatch MCP
server on the user's own computer) read and operate the browser tabs the user
grants it, under user-controlled limits: a master switch, a host allowlist and
a read-only mode.

## Permission justifications

**tabs** — List open tabs with their titles and URLs so the user and the agent
can choose which tab to work with, open new tabs, navigate and close tabs the
agent has access to.

**tabGroups** — Put the tabs the agent opens into one "DISPATCH" tab group, so
the user can always see which tabs the agent is working in.

**scripting** — Read the page (interactive elements, HTML, structured data) and
perform the user-requested actions on it (click, type, scroll, wait for an
element) in tabs the user granted; show the on-page "Dispatch" badge on those
tabs.

**storage** — Keep the user's settings on the device: master switch, port,
access token, mode, host allowlist and granted tabs. Nothing is synced.

**debugger** — Chrome DevTools Protocol features that have no other extension
API: full-page screenshots, trusted key presses and mouse moves (hover, drag),
file input upload, device emulation, and console/network capture the user
starts explicitly. Chrome shows its "is debugging this browser" banner while it
is attached.

**alarms** — Wake the service worker periodically to reconnect to the local
MCP server after Chrome suspends it.

**Host permission `<all_urls>`** — The user decides which sites the agent works
on, so the set of hosts cannot be known in advance. Access is limited at
runtime: nothing works while the master switch is off, the agent can only act
on tabs it was given, and the user's host allowlist is enforced for tabs,
iframes and captured network/console data.

## Remote code

Yes. The `browser_eval` command runs a JavaScript expression sent by the
user's own local MCP server (on 127.0.0.1, authenticated by an optional shared
token) inside a page the user granted, in the page's context — the same thing
DevTools' console does. No code is downloaded from a remote server, and the
extension's own code is entirely in the package. The command is blocked in
read-only mode and outside the host allowlist.

## Data usage

The extension collects no user data and sends nothing to the developer or any
third party. Page content is sent only to the local MCP server on the user's
computer, at the user's request; what the user's AI client does with it next
is under that client's privacy policy.

Certify: does not sell data, does not use or transfer data for unrelated
purposes, does not use it for creditworthiness or lending.

Privacy policy URL: https://github.com/golovencoserghei/DISPATCH/blob/main/PRIVACY.md
