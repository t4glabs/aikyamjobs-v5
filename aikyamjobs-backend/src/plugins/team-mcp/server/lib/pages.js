'use strict';

/**
 * The few HTML pages of the sign-in flow. Every dynamic value goes through
 * esc(). CSP allows no scripts at all, only this page's inline styles, and
 * form posts back to this origin (plus the client's redirect origin, which
 * Chrome checks when the code-step POST answers with a redirect).
 */

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const STYLE = `
  *{box-sizing:border-box}
  body{margin:0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;background:#FBF7F4;color:#1F2421}
  main{max-width:420px;margin:48px auto;padding:0 20px}
  .card{background:#fff;border:1px solid #E7E1DB;border-radius:12px;padding:28px}
  .brand{display:flex;align-items:center;gap:8px;margin-bottom:20px;font-size:20px;font-weight:600}
  .tile{width:28px;height:28px;border-radius:8px;background:#AE4634;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:600}
  .brand span.w{font-weight:300;color:#6B635E}
  h1{font-size:20px;margin:0 0 8px}
  p{margin:0 0 14px;color:#433D39}
  .muted{color:#6B635E;font-size:14px}
  label{display:block;font-weight:600;margin:16px 0 6px}
  input{width:100%;font:inherit;padding:10px 12px;border:1px solid #CFC7BF;border-radius:8px}
  input:focus{outline:2px solid #AE4634;outline-offset:1px}
  button{margin-top:16px;width:100%;font:inherit;font-weight:600;padding:11px;border:0;border-radius:8px;background:#AE4634;color:#fff;cursor:pointer}
  .err{background:#FBEAE7;border:1px solid #E8B4AA;color:#7A2618;padding:10px 12px;border-radius:8px;margin-bottom:14px}
  code{background:#F3EFE7;padding:1px 5px;border-radius:4px}
`;

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title><style>${STYLE}</style></head><body><main><div class="card"><div class="brand"><span class="tile">a</span>aikyam <span class="w">jobs</span></div>${body}</div></main></body></html>`;
}

function send(ctx, status, html, formTargetOrigin) {
  const formAction = ["'self'"];
  if (formTargetOrigin) formAction.push(formTargetOrigin);
  ctx.status = status;
  ctx.set(
    'Content-Security-Policy',
    `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction.join(' ')}; frame-ancestors 'none'; base-uri 'none'`
  );
  ctx.set('X-Frame-Options', 'DENY');
  ctx.type = 'text/html; charset=utf-8';
  ctx.body = html;
}

function errorPage(ctx, status, message) {
  send(ctx, status, page('Cannot connect', `<h1>Cannot connect</h1><p>${esc(message)}</p><p class="muted">Go back to Claude and start connecting again.</p>`));
}

const CLAUDE_HOSTS = ['claude.ai', 'claude.com'];

// Who is asking is shown from the verified return address, never from the
// client's self-chosen name (anyone can register a client called "Claude").
function emailStep(ctx, { action, requestId, redirectHost, error }) {
  const asker = CLAUDE_HOSTS.includes(redirectHost) ? 'Claude' : `An app at ${redirectHost}`;
  send(
    ctx,
    200,
    page(
      'Connect Claude to aikyam jobs',
      `<h1>Connect Claude</h1>
       <p><strong>${esc(asker)}</strong> wants to use the aikyam jobs team tools as you: search jobs, and change or publish them after you confirm each change.</p>
       <p class="muted">Sign-in will return you to <code>${esc(redirectHost)}</code>. Team members only. Only continue if you just clicked Connect in your own Claude.</p>
       ${error ? `<div class="err">${esc(error)}</div>` : ''}
       <form method="post" action="${esc(action)}">
         <input type="hidden" name="request_id" value="${esc(requestId)}">
         <input type="hidden" name="step" value="email">
         <label for="email">Your work email</label>
         <input id="email" name="email" type="email" autocomplete="email" required maxlength="200">
         <button type="submit">Email me a code</button>
       </form>`
    )
  );
}

function codeStep(ctx, { action, requestId, error, redirectOrigin }) {
  send(
    ctx,
    200,
    page(
      'Enter your code',
      `<h1>Check your email</h1>
       <p>If that address has access, we've sent it a 6-digit code. It works for 10 minutes.</p>
       ${error ? `<div class="err">${esc(error)}</div>` : ''}
       <form method="post" action="${esc(action)}">
         <input type="hidden" name="request_id" value="${esc(requestId)}">
         <input type="hidden" name="step" value="code">
         <label for="code">Code</label>
         <input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required>
         <button type="submit">Connect</button>
       </form>`
    ),
    redirectOrigin
  );
}

module.exports = { esc, errorPage, emailStep, codeStep };
