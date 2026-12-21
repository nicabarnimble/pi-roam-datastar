/** Application HTML only. No authentication decisions or streaming machinery. */
const attr = (s: string) => s.replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[c]!);

const js = (s: string) => JSON.stringify(s).replaceAll("<", "\\u003c");

export function output(count: number): string {
  return `<output id="counter-value" aria-live="polite">${count}</output>`;
}

export function launcher(nonce: string, link: string, storageKey: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Open counter</title></head>
<body><p id="status" role="status">Opening counter…</p>
<script nonce="${attr(nonce)}">
(async () => {
  const status = document.getElementById('status');
  try {
    const token = localStorage.getItem(${js(storageKey)});
    if (!token) { status.textContent = 'Sign in to Roam on this origin, then reopen the counter.'; return; }
    const answer = await fetch(${js(link)}, {method:'POST', credentials:'omit', redirect:'error', headers:{Authorization:'Bearer ' + token}});
    if (!answer.ok) { status.textContent = 'Counter access denied (' + answer.status + ').'; return; }
    const {url} = await answer.json();
    const target = new URL(url, location.origin);
    if (target.origin !== location.origin) throw new Error('Invalid counter URL');
    location.replace(target.href);
  } catch { status.textContent = 'Could not open the counter.'; }
})();
</script></body></html>`;
}

export function page(options: {
  nonce: string; open: string; asset: string; events: string; increment: string;
  count: number; canWrite: boolean; storageKey: string; signIn: string;
}): string {
  const { nonce, open, asset, events, increment, count, canWrite, storageKey, signIn } = options;
  const opts = "{headers:window.counterHeaders(),payload:{}}";
  const postOpts = "{headers:window.counterHeaders(),payload:{},retry:'never',openWhenHidden:true}";
  return `<!doctype html>
<html lang="en" data-nonce="${attr(nonce)}">
<head><meta charset="utf-8"><title>Datastar counter</title>
<script nonce="${attr(nonce)}">
history.replaceState(null, '', ${js(open)});
{
  const token = localStorage.getItem(${js(storageKey)});
  const id = ${js(signIn)};
  window.counterHeaders = () => {
    if (!token || !token.startsWith(id + '.')) throw new Error('Reopen the counter after signing in to Roam');
    return {Authorization:'Bearer ' + token};
  };
}
</script>
<script type="module" nonce="${attr(nonce)}" src="${attr(asset)}"></script>
</head>
<body><main data-signals="${attr(JSON.stringify({ count }))}" data-attr:data-count="$count" data-init="${attr(`@get(${js(events)},${opts})`)}">
<h1>Datastar counter</h1>${output(count)}
${canWrite ? `<button type="button" data-on:click="${attr(`@post(${js(increment)},${postOpts})`)}">Increment</button>` : ""}
</main></body></html>`;
}
