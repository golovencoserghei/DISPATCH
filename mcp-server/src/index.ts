#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { createRequire } from "node:module";
import { statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { Bridge } from "./bridge.js";

const PORT = Number(process.env.DISPATCH_PORT || 8765);
const bridge = new Bridge(PORT);

// ../package.json resolves the same from src/ (tsx) and dist/ (published build).
const { version } = createRequire(import.meta.url)("../package.json") as { version: string };
// Sent to the client in the initialize response. Clients such as Claude Code
// put it into the model's system prompt, so this is what makes the agent reach
// for the browser on its own instead of waiting to be told it exists.
const INSTRUCTIONS = `Dispatch drives the user's own, logged-in Chrome through the Dispatch extension — \
the tabs the user has granted, with their cookies, sessions and SSO. Use it for ANY task that \
touches a web page or web app: open a URL, check that a UI change works, reproduce a bug, read a \
logged-in dashboard, fill a form, take a screenshot, read console errors or network requests. \
Prefer it over curl, headless browsers or guessing from source — the user installed it so that you \
would use their real browser.

Workflow:
1. browser_status — if not connected, tell the user to turn the master switch on or grant a tab in \
the popup; do not retry blindly.
2. browser_tabs — granted=true tabs can be used directly (pass tabId) or made current with \
browser_select_tab; browser_open_tab opens a new tab and grants it. When the user names a tab, \
work in that tab; when you need a page of your own, use browser_open_tab — it puts the tab in the \
DISPATCH tab group, so the user always knows where you are working.
3. browser_snapshot gives interactive elements with refs; act with browser_click / browser_type / \
browser_press_key / browser_scroll / browser_hover / browser_drag by ref or CSS selector; \
browser_wait_for after navigation.
4. Observe with browser_screenshot, browser_extract, browser_get_html, browser_eval.
5. Console and network: call browser_debug_start first, then browser_console_logs / \
browser_network / browser_network_body; browser_debug_stop when done.

Rules: the user controls access (master switch, host allowlist, read-only mode). An error about a \
blocked host or read-only mode means ask the user — do not look for a way around it. If an action \
may open alert/confirm/prompt, pass dialog: "accept" or "dismiss", otherwise the page freezes. \
If your client defers tool schemas, load all the browser_* tools you will need in one batch.`;

const server = new McpServer({ name: "dispatch", version }, { instructions: INSTRUCTIONS });

// ── helpers ─────────────────────────────────────────────────────────────────
function text(obj: unknown) {
  const t = typeof obj === "string" ? obj : JSON.stringify(obj, null, 2);
  return { content: [{ type: "text" as const, text: t }] };
}

/** Wrapper: turns bridge/extension errors into a human-readable isError response. */
async function guard(fn: () => Promise<any>) {
  try {
    return await fn();
  } catch (e: any) {
    return {
      content: [{ type: "text" as const, text: "Error: " + (e?.message || String(e)) }],
      isError: true,
    };
  }
}

// There can be several granted tabs (the user grants them in the popup). Page
// commands take an optional tabId: without it they act on the "current" tab,
// with it — on any tab in the granted set, without switching the current one.
// Dialogs can only be answered by a session opened BEFORE the action, so the
// agent says up front what to do if the action opens one.
const DIALOG = {
  dialog: z.enum(["accept", "dismiss"]).optional().describe(
    "If this action may open a JavaScript dialog (alert/confirm/prompt), answer it this way. " +
    "Without it, a dialog freezes the page until the user answers it in the browser."),
  promptText: z.string().optional().describe("Text to enter into a prompt() dialog when accepting"),
};

const TAB_ID = z.number().int().optional()
  .describe("id of a granted tab (granted=true in browser_tabs); omit = current tab");

// ── tools ─────────────────────────────────────────────────────────────────────
server.registerTool(
  "browser_status",
  {
    description:
      "Connection status: whether the extension is connected, browser info, port. " +
      "Call this first if you are unsure the extension is reachable.",
    inputSchema: {},
  },
  async () =>
    text({
      connected: bridge.connected,
      browser: bridge.lastHello,
      port: PORT,
      // hub = this server holds the port and the extension; peer = it shares
      // the browser through the hub of another Claude session.
      role: bridge.role,
      hint: bridge.connected
        ? "Ready. Granted tabs are listed in browser_tabs (granted=true); if there are none, grant access to a tab in the popup."
        : bridge.blockedReason ||
          "Extension not connected. Check that it is installed and the master toggle is on.",
    }),
);

server.registerTool(
  "browser_tabs",
  {
    description:
      "List open browser tabs: id, title, url, active. granted=true — a granted tab; " +
      "it can be read by tabId (snapshot/get_html/extract/eval/…) without switching; current=true — the current tab, " +
      "which commands without tabId act on. There can be several granted tabs — compare their contents. " +
      "dispatchGroup=true — the tab is in the DISPATCH tab group, where agents' own tabs live.",
    inputSchema: {},
  },
  async () => guard(async () => text(await bridge.send("tabs"))),
);

server.registerTool(
  "browser_select_tab",
  {
    description:
      "Make a tab current (and grant it access if not yet granted) by id from browser_tabs. " +
      "Other granted tabs keep their access. To read another granted tab once, " +
      "there is no need to switch — pass tabId to the command itself.",
    inputSchema: { tabId: z.number().int().describe("tab id from browser_tabs") },
  },
  async ({ tabId }) => guard(async () => text(await bridge.send("select_tab", { tabId }))),
);

server.registerTool(
  "browser_navigate",
  {
    description: "Navigate a granted tab (the current one or the one given by tabId) to a URL and wait for it to load.",
    inputSchema: { url: z.string().describe("Full URL, including https://"), tabId: TAB_ID },
  },
  async ({ url, tabId }) => guard(async () => text(await bridge.send("navigate", { url, tabId }, 60000))),
);

server.registerTool(
  "browser_open_tab",
  {
    description:
      "Open a new tab with a URL and (by default) grant it access and make it current; previously granted " +
      "tabs keep their access. The tab goes into the DISPATCH tab group (created if missing), so the user finds " +
      "the agent's tabs in one place. grant=false — open without granting access; active=false — open in the background.",
    inputSchema: {
      url: z.string().optional().describe("URL for the new tab (omit = blank tab)"),
      active: z.boolean().optional().describe("Make it active (default: true)"),
      grant: z.boolean().optional().describe("Grant access to the new tab (default: true)"),
    },
  },
  async ({ url, active, grant }) =>
    guard(async () => text(await bridge.send("open_tab", { url, active, grant }, 60000))),
);

server.registerTool(
  "browser_close_tab",
  {
    description:
      "Close a granted tab (the current one or the one given by tabId). Non-granted tabs cannot be closed: " +
      "tabId must be one of the granted tabs — otherwise grant it access first via browser_select_tab.",
    inputSchema: { tabId: TAB_ID },
  },
  async ({ tabId }) => guard(async () => text(await bridge.send("close_tab", { tabId }))),
);

server.registerTool(
  "browser_snapshot",
  {
    description:
      "Snapshot of the page's interactive elements: a list with ref, role, name. " +
      "Use ref in browser_click / browser_type. More compact than full HTML. " +
      "Nested frames on hosts outside the allowlist are excluded from the snapshot — their count is in skippedFrames.",
    inputSchema: { tabId: TAB_ID },
  },
  async ({ tabId }) => guard(async () => text(await bridge.send("snapshot", { tabId }))),
);

server.registerTool(
  "browser_get_html",
  {
    description: "Return the outerHTML of the whole page or of a node matched by a CSS selector (truncated to 200K).",
    inputSchema: {
      selector: z.string().optional().describe("CSS selector; omit = whole page"),
      tabId: TAB_ID,
    },
  },
  async ({ selector, tabId }) => guard(async () => text(await bridge.send("get_html", { selector, tabId }))),
);

server.registerTool(
  "browser_eval",
  {
    description:
      "Run JS in the page context (main world, with access to window/DOM) and return the result as JSON. " +
      "Top-level await is NOT supported — use .then(). The return value must be serializable.",
    inputSchema: { expression: z.string().describe("JS expression, e.g. document.title"), tabId: TAB_ID },
  },
  async ({ expression, tabId }) =>
    guard(async () => {
      const r = await bridge.send<{ json: string }>("eval", { expression, tabId });
      return text(r.json);
    }),
);

server.registerTool(
  "browser_click",
  {
    description:
      "Click an element: either a ref from browser_snapshot or a CSS selector. " +
      "For buttons that ask “Are you sure?” pass dialog: \"accept\" (or \"dismiss\").",
    inputSchema: {
      ref: z.string().optional().describe("ref from snapshot, e.g. e12"),
      selector: z.string().optional().describe("CSS selector (if no ref)"),
      tabId: TAB_ID,
      ...DIALOG,
    },
  },
  async ({ ref, selector, tabId, dialog, promptText }) =>
    guard(async () => text(await bridge.send("click", { ref, selector, tabId, dialog, promptText }))),
);

server.registerTool(
  "browser_type",
  {
    description:
      "Type text into a field (input/textarea/contenteditable) by ref or CSS selector. " +
      "For a <select>, text is the option's value or visible label.",
    inputSchema: {
      ref: z.string().optional().describe("ref from snapshot"),
      selector: z.string().optional().describe("CSS selector (if no ref)"),
      text: z.string().describe("Text to type, or the option to pick in a <select>"),
      submit: z.boolean().optional().describe("Submit the form / press Enter after typing"),
      tabId: TAB_ID,
      ...DIALOG,
    },
  },
  async ({ ref, selector, text: value, submit, tabId, dialog, promptText }) =>
    guard(async () => text(await bridge.send("type", { ref, selector, text: value, submit, tabId, dialog, promptText }))),
);

server.registerTool(
  "browser_hover",
  {
    description:
      "Move the mouse over an element (real mouse event via CDP, so CSS :hover works) — " +
      "reveals menus, tooltips and row actions that only appear on mouse-over. Top frame only. " +
      "A tab behind another one is brought to the front and left there (hiding it again would drop the hover). " +
      "Allowed in read-only mode.",
    inputSchema: {
      ref: z.string().optional().describe("ref from snapshot"),
      selector: z.string().optional().describe("CSS selector (if no ref)"),
      tabId: TAB_ID,
    },
  },
  async ({ ref, selector, tabId }) =>
    guard(async () => text(await bridge.send("hover", { ref, selector, tabId }))),
);

server.registerTool(
  "browser_drag",
  {
    description:
      "Drag one element onto another: kanban cards, sortable lists, sliders, drop zones. " +
      "Works for both mouse-driven widgets and native HTML5 drag-and-drop. Top frame only; " +
      "the source is scrolled into view and the target must be visible at the same time. " +
      "A tab behind another one is shown for the drag, then the user's tab is brought back.",
    inputSchema: {
      fromRef: z.string().optional().describe("ref of the element to drag"),
      fromSelector: z.string().optional().describe("CSS selector of the element to drag (if no fromRef)"),
      toRef: z.string().optional().describe("ref of the drop target"),
      toSelector: z.string().optional().describe("CSS selector of the drop target (if no toRef)"),
      tabId: TAB_ID,
    },
  },
  async ({ fromRef, fromSelector, toRef, toSelector, tabId }) =>
    guard(async () => text(await bridge.send("drag", { fromRef, fromSelector, toRef, toSelector, tabId }))),
);

server.registerTool(
  "browser_upload_file",
  {
    description:
      "Put local files into an <input type=file>, as if the user picked them. Paths must be absolute " +
      "and exist on this machine. Styled upload buttons usually hide the real input — target it with " +
      "selector \"input[type=file]\". Top frame only. Blocked in read-only mode.",
    inputSchema: {
      files: z.array(z.string()).min(1).describe("Absolute paths of the files to upload"),
      ref: z.string().optional().describe("ref of the file input"),
      selector: z.string().optional().describe("CSS selector of the file input (if no ref)"),
      tabId: TAB_ID,
    },
  },
  async ({ files, ref, selector, tabId }) =>
    guard(async () => {
      for (const f of files) {
        if (!isAbsolute(f)) throw new Error(`not an absolute path: ${f}`);
        let isFile = false;
        try { isFile = statSync(f).isFile(); } catch { /* reported below */ }
        if (!isFile) throw new Error(`no such file: ${f}`);
      }
      return text(await bridge.send("upload_file", { files, ref, selector, tabId }));
    }),
);

server.registerTool(
  "browser_wait_for",
  {
    description: "Wait for an element matching a CSS selector to appear (or just wait).",
    inputSchema: {
      selector: z.string().optional().describe("CSS selector to wait for"),
      timeoutMs: z.number().int().optional().describe("Timeout, ms (default 10000)"),
      tabId: TAB_ID,
    },
  },
  async ({ selector, timeoutMs, tabId }) =>
    guard(async () => text(await bridge.send("wait_for", { selector, timeoutMs, tabId }, (timeoutMs ?? 10000) + 5000))),
);

server.registerTool(
  "browser_screenshot",
  {
    description:
      "Screenshot of a granted tab (the current one or the one given by tabId). fullPage=true captures the whole page via CDP " +
      "(the Chrome debugging bar appears temporarily); otherwise only the visible area.",
    inputSchema: { fullPage: z.boolean().optional().describe("Capture the entire page"), tabId: TAB_ID },
  },
  async ({ fullPage, tabId }) =>
    guard(async () => {
      const r = await bridge.send<{ data: string }>("screenshot", { fullPage: !!fullPage, tabId }, 60000);
      return { content: [{ type: "image" as const, data: r.data, mimeType: "image/png" }] };
    }),
);

server.registerTool(
  "browser_scroll",
  {
    description:
      "Scroll the page or a container. toBottom=true — all the way to the bottom (for infinite feeds); " +
      "otherwise by dx/dy pixels. Without selector, scrolls the page itself.",
    inputSchema: {
      selector: z.string().optional().describe("CSS selector of the scroll container"),
      dx: z.number().optional().describe("Horizontal scroll, px"),
      dy: z.number().optional().describe("Vertical scroll, px"),
      toBottom: z.boolean().optional().describe("Scroll to the end"),
      tabId: TAB_ID,
    },
  },
  async ({ selector, dx, dy, toBottom, tabId }) =>
    guard(async () => text(await bridge.send("scroll", { selector, dx, dy, toBottom, tabId }))),
);

server.registerTool(
  "browser_press_key",
  {
    description:
      "Press a key via CDP (more reliable than synthetic DOM events). Special keys: " +
      "Enter, Tab, Escape, Backspace, Delete, ArrowUp/Down/Left/Right, Home, End, PageUp, PageDown, Space. " +
      "A single printable character also works. The key goes to the currently focused element (or to selector, if given).",
    inputSchema: {
      key: z.string().describe("Key, e.g. Enter or a"),
      selector: z.string().optional().describe("CSS selector — focus it before pressing"),
      ...DIALOG,
    },
  },
  async ({ key, selector, dialog, promptText }) =>
    guard(async () => text(await bridge.send("press_key", { key, selector, dialog, promptText }))),
);

server.registerTool(
  "browser_extract",
  {
    description:
      "Structured data extraction by CSS selectors. fields is a map {name: {selector, attr}}, " +
      "attr defaults to 'text' (also 'html', 'href', 'src' or any attribute). " +
      "multiple=true + container — return an array of objects, one per container element (cards, table rows).",
    inputSchema: {
      container: z.string().optional().describe("Selector of the repeating block (with multiple) or of the scope area"),
      fields: z
        .record(z.object({ selector: z.string().optional(), attr: z.string().optional() }))
        .describe("{ title: {selector:'h2'}, link: {selector:'a', attr:'href'} }"),
      multiple: z.boolean().optional().describe("Collect an array, one entry per container"),
      tabId: TAB_ID,
    },
  },
  async ({ container, fields, multiple, tabId }) =>
    guard(async () => text(await bridge.send("extract", { container, fields, multiple, tabId }))),
);

// ── debugging: network and console capture (persistent CDP session) ──────────────
server.registerTool(
  "browser_debug_start",
  {
    description:
      "Start capturing console and network on the granted tab (opens a CDP session; " +
      "the Chrome debugging banner appears). After this, browser_console_logs and browser_network work. " +
      "Turn it off with browser_debug_stop.",
    inputSchema: {},
  },
  async () => guard(async () => text(await bridge.send("debug_start"))),
);

server.registerTool(
  "browser_debug_stop",
  {
    description: "Stop capturing, close the CDP session (removing the debugging banner), and clear the buffers.",
    inputSchema: {},
  },
  async () => guard(async () => text(await bridge.send("debug_stop"))),
);

server.registerTool(
  "browser_console_logs",
  {
    description:
      "Read accumulated console logs, unhandled exceptions and browser warnings. " +
      "Requires browser_debug_start. level filters by level (log/info/warn/error).",
    inputSchema: {
      level: z.string().optional().describe("Level filter: log|info|warn|error|debug"),
      clear: z.boolean().optional().describe("Clear the buffer after reading"),
    },
  },
  async ({ level, clear }) =>
    guard(async () => text(await bridge.send("console_logs", { level, clear }))),
);

server.registerTool(
  "browser_network",
  {
    description:
      "List captured network requests (metadata: method, status, type, size, URL). " +
      "Requires browser_debug_start. filter is a URL substring. Get the response body via browser_network_body.",
    inputSchema: {
      filter: z.string().optional().describe("Keep only requests whose URL contains this substring"),
      clear: z.boolean().optional().describe("Clear the buffer after reading"),
    },
  },
  async ({ filter, clear }) =>
    guard(async () => text(await bridge.send("network", { filter, clear }))),
);

server.registerTool(
  "browser_network_body",
  {
    description:
      "Response body of a specific request by requestId (from browser_network). " +
      "Works while the debug session is active and the resource has not been evicted from memory. Truncated to 200K.",
    inputSchema: { requestId: z.string().describe("requestId from browser_network") },
  },
  async ({ requestId }) =>
    guard(async () => text(await bridge.send("network_body", { requestId }))),
);

server.registerTool(
  "browser_emulate",
  {
    description:
      "Device/environment emulation via CDP (opens a debug session — the banner is visible). " +
      "Counts as a modifying command: blocked in read-only mode. " +
      "device: 'iPhone 14' | 'Pixel 7' | 'iPad'. Or set viewport / userAgent / geolocation manually. " +
      "reset=true removes all overrides and closes the session.",
    inputSchema: {
      device: z.string().optional().describe("Device preset: iPhone 14 | Pixel 7 | iPad"),
      viewport: z
        .object({
          width: z.number(),
          height: z.number(),
          deviceScaleFactor: z.number().optional(),
          mobile: z.boolean().optional(),
        })
        .optional()
        .describe("Manual viewport size"),
      userAgent: z.string().optional().describe("Override the User-Agent"),
      geolocation: z
        .object({ latitude: z.number(), longitude: z.number(), accuracy: z.number().optional() })
        .optional()
        .describe("Override the geolocation"),
      reset: z.boolean().optional().describe("Remove all emulation and close the debug session"),
    },
  },
  async ({ device, viewport, userAgent, geolocation, reset }) =>
    guard(async () => text(await bridge.send("emulate", { device, viewport, userAgent, geolocation, reset }))),
);

// ── startup ───────────────────────────────────────────────────────────────────
const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`[dispatch] MCP server ready (WS ws://127.0.0.1:${PORT})`);
