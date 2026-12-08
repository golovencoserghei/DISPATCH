// Renders the Chrome Web Store images (screenshots 1280x800, small promo tile
// 440x280) into store/images/out/ with a headless Chrome.
//
// The popup in the screenshots is the REAL extension/popup.html + popup.js:
// a stub `chrome` object feeds it a fixed state and the English messages, so
// the pictures follow the UI when it changes — rerun this script.
//
//   node store/images/build.mjs            # needs google-chrome or chromium
//   DISPATCH_CHROME=/path/to/chrome node store/images/build.mjs
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const ext = root + "extension/";
const out = root + "store/images/out/";
const tmp = root + "store/images/.build/";
rmSync(tmp, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });
mkdirSync(out, { recursive: true });

const chromeBin = process.env.DISPATCH_CHROME ||
  ["/usr/bin/google-chrome-stable", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find(existsSync);
if (!chromeBin) { console.error("no Chrome found; set DISPATCH_CHROME"); process.exit(1); }

const messages = JSON.parse(readFileSync(ext + "_locales/en/messages.json", "utf8"));
const icon = readFileSync(ext + "icons/icon.svg", "utf8");
const GREEN = "#1f7a35";

// ── the real popup with a stub chrome API ────────────────────────────────────
function popupPage(name, state) {
  const stub = `<script>
    const MESSAGES = ${JSON.stringify(messages)};
    const STATE = ${JSON.stringify(state)};
    window.chrome = {
      i18n: {
        getUILanguage: () => "en",
        getMessage(key, subs = []) {
          const m = MESSAGES[key]; if (!m) return "";
          return m.message.replace(/\\$([A-Za-z_]+)\\$/g, (_, ph) => {
            const p = m.placeholders && m.placeholders[ph.toLowerCase()];
            const i = p ? Number(p.content.slice(1)) - 1 : -1;
            return i >= 0 ? (subs[i] ?? "") : "";
          });
        },
      },
      runtime: { sendMessage: (msg, cb) => setTimeout(() => cb(STATE), 0), reload() {} },
    };
  </script>`;
  const html = readFileSync(ext + "popup.html", "utf8")
    .replace('<script src="popup.js"></script>', `${stub}<script src="${ext}popup.js"></script>`)
    // light theme for the pictures, whatever the build machine prefers
    .replace(":root { color-scheme: light dark; }", ":root { color-scheme: light; } body { background: #fff; color: #1d1d1f; }");
  writeFileSync(tmp + name, html);
  return "file://" + tmp + name;
}

const baseState = {
  enabled: true, connected: true, port: 8765, hasToken: true, mode: "full",
  allowlist: ["localhost", "*.mycompany.dev"],
  grantedTabs: [
    { id: 412, title: "Orders — Admin dashboard", url: "https://admin.mycompany.dev/orders", current: true },
    { id: 418, title: "Checkout — localhost:3000", url: "http://localhost:3000/checkout", current: false },
  ],
  debug: { active: true, net: 37, console: 4 },
  log: [
    "10:42:18  snapshot #412 → 58 elements",
    "10:42:21  click e14 (Export CSV) #412",
    "10:42:22  network #412 → 37 requests",
    "10:42:30  open_tab localhost:3000 → #418",
    "10:42:33  type e3 #418",
    "10:42:34  screenshot #418",
  ],
};
const popupFull = popupPage("popup-full.html", baseState);
const popupRO = popupPage("popup-ro.html", {
  ...baseState, mode: "readonly", debug: { active: false },
  grantedTabs: [{ id: 412, title: "Orders — Admin dashboard", url: "https://admin.mycompany.dev/orders", current: true }],
  log: ["10:51:02  ✕ click blocked: read-only mode", "10:50:57  screenshot #412", "10:50:55  snapshot #412 → 58 elements"],
});

// ── scenes ───────────────────────────────────────────────────────────────────
const css = `
  * { box-sizing: border-box; }
  html, body { margin: 0; width: 1280px; height: 800px; overflow: hidden; }
  body { font: 18px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #1d1d1f;
         background: linear-gradient(135deg, #f3f7f4 0%, #e5efe8 100%); }
  .wrap { display: flex; height: 100%; padding: 64px 72px; gap: 56px; align-items: center; }
  .text { flex: 1; }
  .brand { display: flex; align-items: center; gap: 12px; font-weight: 700; font-size: 22px; color: ${GREEN}; margin-bottom: 26px; }
  .brand svg { width: 40px; height: 40px; }
  h1 { font-size: 46px; line-height: 1.12; margin: 0 0 20px; letter-spacing: -0.5px; }
  p.lead { font-size: 21px; color: #444; margin: 0 0 26px; }
  ul { margin: 0; padding: 0; list-style: none; }
  li { margin: 0 0 13px; padding-left: 34px; position: relative; font-size: 19px; }
  li::before { content: "✓"; position: absolute; left: 0; top: -1px; width: 24px; height: 24px; border-radius: 50%;
               background: ${GREEN}; color: #fff; font-size: 14px; font-weight: 700; display: grid; place-items: center; }
  li b { font-weight: 650; }
  .frame { flex: none; background: #fff; border-radius: 14px; box-shadow: 0 18px 50px rgba(20,60,30,.22), 0 2px 6px rgba(0,0,0,.08);
           overflow: hidden; }
  .frame iframe { border: 0; display: block; }
  .warn li::before { content: "!"; background: #b3261e; }
`;
const brand = `<div class="brand">${icon}<span>Dispatch</span></div>`;
// The popup body is 320px wide plus 2×14px padding.
const POPUP_W = 348;
const popupFrame = (src, h, k) =>
  `<div class="frame" style="width:${POPUP_W * k}px;height:${h * k}px">
     <iframe src="${src}" style="width:${POPUP_W}px;height:${h}px;transform:scale(${k});transform-origin:0 0"></iframe></div>`;

const scenes = {
  "1-real-browser": `
    <div class="wrap"><div class="text">${brand}
      <h1>Let your AI agent use your real Chrome</h1>
      <p class="lead">Claude Code, Cursor or any MCP client works in the browser where you are already logged in — SSO, 2FA and internal tools included.</p>
      <ul>
        <li><b>Read pages</b> — elements, HTML, structured data, screenshots</li>
        <li><b>Act</b> — click, type, hover, drag, upload, run JavaScript</li>
        <li><b>Debug</b> — console logs, network requests and responses</li>
        <li><b>Open source</b>, runs locally, no telemetry</li>
      </ul></div>
      ${popupFrame(popupFull, 742, 1.02)}
    </div>`,

  "2-guardrails": `
    <div class="wrap"><div class="text">${brand}
      <h1>Hard limits you can see and flip</h1>
      <ul>
        <li><b>Master switch</b> — off by default; off means no connection at all</li>
        <li><b>Host allowlist</b> — checked for tabs, iframes and captured traffic</li>
        <li><b>Read-only mode</b> — the agent looks but cannot click, type or run JS</li>
        <li><b>Access token</b> — other local programs cannot connect</li>
        <li><b>Action log</b> — see what the agent did</li>
      </ul></div>
      ${popupFrame(popupRO, 668, 1.12)}
    </div>`,

  "3-visible": `
    <div style="padding:46px 72px 0">${brand.replace('margin-bottom: 26px', '')}
      <h1 style="font-size:38px;margin:0 0 8px">Always visible where the agent works</h1>
      <p class="lead" style="font-size:19px;margin:0 0 26px">Tabs the agent opens land in the <b>DISPATCH</b> tab group · every tab it can touch shows a badge</p>
    </div>
    <div style="margin:0 72px;height:560px;border-radius:12px;overflow:hidden;background:#fff;box-shadow:0 18px 50px rgba(20,60,30,.22)">
      <div style="background:#dfe3e8;height:44px;display:flex;align-items:flex-end;gap:2px;padding:0 10px;font-size:13px">
        <div style="padding:9px 14px;color:#555">📧 Inbox</div>
        <div style="padding:9px 14px;color:#555">📅 Calendar</div>
        <div style="margin:0 4px 9px 10px;padding:2px 9px;border-radius:6px;background:#1a73e8;color:#fff;font-weight:700;font-size:12px">DISPATCH</div>
        <div style="padding:9px 14px;background:#fff;border-radius:9px 9px 0 0;border-bottom:3px solid #1a73e8">Orders — Admin dashboard</div>
        <div style="padding:9px 14px;color:#555;border-bottom:3px solid #1a73e8">Checkout — localhost:3000</div>
      </div>
      <div style="height:40px;border-bottom:1px solid #e3e3e3;display:flex;align-items:center;padding:0 16px">
        <div style="flex:1;background:#f1f3f4;border-radius:16px;padding:6px 14px;font-size:14px;color:#444">admin.mycompany.dev/orders</div>
      </div>
      <div style="position:relative;height:476px;padding:26px 32px;font-size:15px">
        <div style="font-size:24px;font-weight:650;margin-bottom:16px">Orders</div>
        <table style="width:100%;border-collapse:collapse;font-size:15px">
          <tr style="text-align:left;color:#666"><th style="padding:8px">#</th><th>Customer</th><th>Total</th><th>Status</th></tr>
          ${[["10482","A. Popescu","$120.00","Paid"],["10481","M. Rusu","$64.50","Refunded"],["10480","I. Ceban","$310.20","Paid"],["10479","D. Lungu","$18.90","Pending"],["10478","S. Moraru","$99.00","Paid"]]
            .map((r) => `<tr style="border-top:1px solid #eee"><td style="padding:10px 8px">${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td><td>${r[3]}</td></tr>`).join("")}
        </table>
        <div style="position:absolute;right:14px;bottom:14px;display:flex;align-items:center;gap:7px;padding:6px 13px;border-radius:999px;
                    font:500 15px/1.4 system-ui,sans-serif;color:#fff;background:rgba(28,110,50,.92);box-shadow:0 2px 8px rgba(0,0,0,.28)">
          <span style="width:9px;height:9px;border-radius:50%;background:#7ee08a"></span>Dispatch · full access</div>
      </div>
    </div>`,

  "4-risks": `
    <div class="wrap warn"><div class="text">${brand}
      <h1>Powerful — read this before you install</h1>
      <p class="lead">On a tab you grant, the agent acts <b>as you</b>, with your logins. Guardrails reduce the risk; they do not remove it.</p>
      <ul>
        <li><b>Agents make mistakes</b> and pages can try to trick them (prompt injection)</li>
        <li><b>What the agent reads goes to your AI provider</b> — including network data</li>
        <li><b>It can run JavaScript</b> in granted pages and upload local files</li>
        <li><b>Keep it off</b> when idle, set an allowlist and a token, use read-only to look</li>
      </ul></div>
    </div>`,
};

// ── render ───────────────────────────────────────────────────────────────────
function shot(name, html, w, h) {
  const file = tmp + name + ".html";
  writeFileSync(file, `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${css}</style></head><body>${html}</body></html>`);
  const png = out + name + ".png";
  const r = spawnSync(chromeBin, [
    "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check",
    "--allow-file-access-from-files", "--force-device-scale-factor=1", `--user-data-dir=${tmp}profile`,
    `--window-size=${w},${h}`, "--virtual-time-budget=3000", `--screenshot=${png}`, "file://" + file,
  ], { encoding: "utf8" });
  if (r.status !== 0 || !existsSync(png)) { console.error(r.stderr); process.exit(1); }
  console.log(png);
}

for (const [name, html] of Object.entries(scenes)) shot("screenshot-" + name, html, 1280, 800);

shot("promo-small-440x280", `
  <div style="width:440px;height:280px;display:flex;flex-direction:column;justify-content:center;padding:0 34px;
              background:linear-gradient(135deg, ${GREEN} 0%, #145226 100%);color:#fff">
    <div style="display:flex;align-items:center;gap:14px">
      <div style="width:64px;height:64px;background:#fff;border-radius:16px;padding:4px">${icon}</div>
      <div style="font-size:38px;font-weight:750;letter-spacing:-0.5px">Dispatch</div>
    </div>
    <div style="font-size:21px;line-height:1.3;margin-top:18px;font-weight:550">Your real Chrome<br>for AI agents</div>
    <div style="font-size:14px;opacity:.85;margin-top:10px">Kill switch · allowlist · read-only</div>
  </div>`.replace(/^/, '<style>html,body{width:440px;height:280px}</style>'), 440, 280);

rmSync(tmp, { recursive: true, force: true });
