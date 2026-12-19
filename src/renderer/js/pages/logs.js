/** Vespera Logs page — local diagnostics for when something goes wrong. */
import { icon } from '../icons.js';
import { toast } from '../toasts.js';

export function renderLogs(container, ctx) {
  container.innerHTML = `
    <div class="page">
      <span class="eyebrow">DIAGNOSTICS, KEPT ON THIS DEVICE</span>
      <h1 class="page-title">Logs</h1>
      <p class="page-sub">Startup steps, service status and errors Vespera recorded on this
        device. If something breaks, the most recent lines at the bottom usually say why.
        Logs can mention file paths and website addresses, so skim before sharing them.</p>

      <div class="row" style="margin-bottom:18px;flex-wrap:wrap">
        <button class="btn btn-primary" id="log-refresh">${icon('refresh')} Refresh</button>
        <button class="btn" id="log-copy">${icon('copy')} Copy logs</button>
        <button class="btn" id="log-open" ${window.vespera ? '' : 'disabled title="Available in the desktop app"'}>${icon('external')} Open log folder</button>
        <span class="chip" id="log-path-chip">${icon('logs')} ${window.vespera ? 'log file' : 'this session only'}</span>
      </div>

      <div class="card" style="padding:0;overflow:hidden">
        <pre id="log-body" style="margin:0;padding:18px;max-height:65vh;overflow:auto;
          font-family:var(--font-mono);font-size:11.5px;line-height:1.75;
          user-select:text;white-space:pre-wrap;word-break:break-word">Loading log…</pre>
      </div>
      <p class="small faint" style="margin-top:14px">Nothing here is uploaded. Copying or opening the
        folder is the only way logs leave this page, and only when you ask.</p>
    </div>`;

  const body = container.querySelector('#log-body');

  async function refresh() {
    if (!window.vespera) {
      body.textContent = 'Browser diagnostics for this session\n\n' + (ctx.diagnostics().map((d) => new Date(d.at).toISOString() + ' ' + d.message).join('\n') || 'No errors recorded in this session.') + '\n\nHosted service logs are kept by the preview host. The desktop app keeps a log file you can open from here.';
      return;
    }
    try {
      const [text, p] = await Promise.all([
        window.vespera.app.readLog(),
        window.vespera.app.logPath(),
      ]);
      body.textContent = text || 'The log file is empty — Vespera has nothing to report yet.';
      const chip = container.querySelector('#log-path-chip');
      if (chip && p) {
        chip.textContent = p;
        chip.title = p;
      }
      body.scrollTop = body.scrollHeight;
    } catch (err) {
      body.textContent = 'Could not read the log file. ' + (err?.message || 'Try Refresh, or open the log folder instead.');
    }
  }

  container.querySelector('#log-refresh').addEventListener('click', () => refresh());
  container.querySelector('#log-copy').addEventListener('click', async () => {
    const text = body.textContent || '';
    if (!text.trim()) return toast('There is nothing to copy yet.', 'info');
    try {
      await navigator.clipboard.writeText(text);
      toast('Logs copied. Skim for file paths or addresses before sharing.', 'ok', 6000);
    } catch {
      toast('Copying was blocked here. Select the log text and copy it manually.', 'error', 6000);
    }
  });
  container.querySelector('#log-open').addEventListener('click', async () => {
    if (!window.vespera) return toast('Available in the desktop app', 'info');
    const result = await window.vespera.app.openLogs();
    toast(result.ok ? 'Opened ' + result.path : result.message || 'Could not open log folder', result.ok ? 'ok' : 'error');
  });

  refresh();
}
