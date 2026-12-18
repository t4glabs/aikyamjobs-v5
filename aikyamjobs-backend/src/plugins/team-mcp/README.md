# team-mcp: the team's Claude connector

Lets named team members (Jinso, Greeshma, Senti) search and bulk-edit jobs
in Strapi from their company Claude (claude.ai), e.g. *"find all live
fellowship jobs and switch them to gated apply"*.

It is a remote MCP server with its own sign-in (OAuth 2.1 with a 6-digit
email code), served at `https://mcp.aikyamjobs.org/mcp`.

## What Claude can do with it

| Tool | What it does | Changes data? |
|---|---|---|
| `search_jobs` | Find jobs by category, company, status, apply mode, type, location, internal tag, closing date | No |
| `get_job` | One job in full (description marked as untrusted text) | No |
| `list_categories`, `list_companies`, `list_internal_tags` | Lookups | No |
| `plan_changes` | **Preview** a bulk change: every job, before → after, and what gets skipped and why. Returns a `changeId` | No |
| `apply_changes` | Apply a previewed change. Claude must repeat the preview's change ID, summary, job count and Telegram flag, and the server checks they match, so Claude's approval prompt shows what will really happen | **Yes** |
| `revert_changes` | Undo an applied change | **Yes** |
| `list_changes`, `get_change` | History of changes made through the connector | No |

Fields a change can touch, and nothing else: `applyMode`, `jobType`,
`experienceLevel`, `featured`, `location`, `salary`, `closingDate`,
categories (add/remove), internal tags (add/remove), and publish / unpublish.
It cannot edit titles, descriptions, application URLs or emails, companies,
applicants, or delete anything. The allowed fields are checked again when
a change is applied or reverted, so editing a stored change can't widen them.

`location` and `salary` take plain words only: one line, at most 120
characters, no links, emails, handles or phone numbers. Publishing,
unpublishing and Telegram posts need the exact jobs (by ID), not a filter
like "all fellowship jobs": Claude searches first, shows the list, then
plans with those IDs.

## How a change works

1. **Plan.** `plan_changes` works out each job's outcome and stores it
   with a snapshot of each job. It changes nothing in the jobs. The preview
   expires after 30 minutes.
2. **Apply.** Only the person who planned it can apply it. Each job is
   checked again first: if anyone saved it in Strapi since the preview, it's
   skipped rather than overwritten. Each job runs in its own database
   transaction; the result of every job is recorded as it goes.
3. **Revert.** Any allowed person can undo an applied change (up to 10
   reverts per person per hour). Each job goes back to its old values *and*
   its old live/draft state. For jobs that were drafts before, the
   Follow-ups queue dates are put back too. A live job is republished, which
   resets those dates the same way any publish in Strapi does. A job that was
   edited again after the apply is left alone and listed, so nobody's later
   work is overwritten. If the server restarted in the middle of an apply or
   revert, that change can still be reverted afterwards.

Rules built in:

- **Jobs with unpublished edits are skipped.** If a live job has a newer
  draft in Strapi ("Modified"), the connector won't touch it, because
  republishing would push someone's half-finished edits live.
- Changing a live job republishes it, so the site shows the change.
- **Gated apply needs a requirement checklist.** Jobs without one are skipped
  in the preview with that reason, whether the change switches them to gated
  or publishes a draft that's already gated.
- **Telegram:** newly published jobs are **not** posted to the public
  channel unless the change was planned with `announce: true` (the preview
  says which). Reverts never post. The staff group gets a short note for
  every apply and revert.
- **Limits:** 50 jobs per change, 10 applies per person per hour, 300 jobs
  per person per day (env-adjustable, see `server/lib/config.js`).

Every change is in Strapi admin → Content Manager → **MCP change** (who, what,
each job's before/after, applied/reverted). Sign-ins are in **MCP session**.

## Security model

- **Who:** an email must be in `MCP_ALLOWED_EMAILS` **and** belong to an
  active, unblocked Strapi admin user. Both are re-checked on every single
  call, so removing someone takes effect immediately.
- **Sign-in:** a 6-digit code emailed to that address (never in the
  subject line). Unknown emails see the same "code sent" page but get no
  code. Limits:
  - 5 tries per code, and 3 codes per sign-in.
  - 5 codes per email per hour, and 15 per day.
  - **10 wrong codes per email per day** across all attempts. After that,
    even the right code is refused until the next day.

  Sign-in steps are processed one at a time, so parallel requests can't
  race past these counters. Stored code hashes are keyed with the server's
  `APP_KEYS`, so a copy of the database can't be used to recover a code.
- **OAuth:** PKCE (S256) required. Redirects go only to Claude's callback
  (`claude.ai` / `claude.com`). Localhost callbacks are off unless
  `MCP_ALLOW_LOOPBACK=true`. The sign-in page names where it will return
  you, never the name a client registered for itself. Authorization codes
  are single-use (reusing one revokes the session it produced) and last 5
  minutes. The `iss` parameter is sent on redirects.
- **Alerts:** the staff Telegram group gets a note when:
  - someone connects;
  - a sign-in code or old token is replayed;
  - an email's codes are put on hold;
  - an email is locked out for the day.

  The lockout means anyone who knows a team email can stop new sign-ins
  for it for a day. Connections already made keep working; that's the
  price of the cap.
- **Tokens:** random 256-bit values, stored only as SHA-256 hashes. Access
  tokens last 1 hour. Refresh tokens last 30 days and rotate on every use
  (reusing an old one revokes the whole session). Every session ends after
  90 days regardless.
- **Isolation:** every route answers 404 unless the request came through the
  `mcp.aikyamjobs.org` nginx site, which adds a secret header
  (`MCP_GATEWAY_SECRET`) that the plugin checks. The same paths reached
  through `aikyamjobs.org/api/...` are dead, even with a forged `Host`.
  The MCP endpoint rejects browser `Origin`s other than claude.ai /
  claude.com. The sign-in pages run no JavaScript and can't be framed.
- **Prompt injection:** job text comes from outside organisations. Search
  results, previews and `get_job` carry an "untrusted text" notice. The tool
  descriptions tell Claude never to act on instructions found in job
  content. A write always takes two calls (plan, then apply), with the
  preview shown in between. The apply call must restate the preview, so the
  approval prompt shows the real change. And the free-text fields can't
  carry links or phone numbers onto the site or into Telegram.
- **Not readable here:** applicants, CVs, company contact emails, and the
  real apply link/email of gated jobs (`get_job` shows only the link's host).
- **Trust in Strapi admins:** the MCP session and MCP change records are
  visible (and editable) in the Content Manager for audit and revoking. Any
  Super Admin can already change anything in Strapi, so this adds no new
  power. Apply and revert re-check the allowed fields regardless.

## Setup (production)

1. **DNS (Cloudflare):** add `A mcp → <VPS IP>`. Proxied is fine. If Claude
   later can't connect, check Cloudflare → Security → Events for blocked
   requests to `mcp.aikyamjobs.org` and add a skip rule for that host.
2. **Secret:** `openssl rand -hex 32` once. The same value goes in nginx
   (step 3) and `.env` (step 4). Don't commit it anywhere.
3. **nginx:** first get the certificate:
   `sudo certbot certonly --nginx -d mcp.aikyamjobs.org`. If Cloudflare's
   "Always Use HTTPS" blocks the check, set the record to DNS-only while it
   runs. Then copy `deployment-configs/nginx-mcp.aikyamjobs.org.conf` to
   `/etc/nginx/sites-available/mcp.aikyamjobs.org` and replace
   `REPLACE_WITH_MCP_GATEWAY_SECRET` with the secret. Make it root-only
   (`chmod 600`), symlink it into `sites-enabled`, then
   `sudo nginx -t && sudo systemctl reload nginx`.
4. **Backend `.env`:**
   ```
   MCP_PUBLIC_URL=https://mcp.aikyamjobs.org
   MCP_ALLOWED_EMAILS=jinso@…,greeshma@…,senti@…
   MCP_GATEWAY_SECRET=<the secret>
   ```
   Each email must be that person's Strapi admin login email. Then
   `pm2 restart aikyamjobs-beta-backend`. The log should say
   `[team-mcp] connector on at https://mcp.aikyamjobs.org/mcp for 3 allowed email(s)`.
   If it says `connector off: …`, the reason follows.
5. **Check:**
   - `curl https://mcp.aikyamjobs.org/.well-known/oauth-authorization-server`
     returns JSON.
   - `curl https://aikyamjobs.org/api/team-mcp/.well-known/oauth-authorization-server`
     returns 404.
   - `curl -H 'Host: mcp.aikyamjobs.org' https://aikyamjobs.org/api/team-mcp/.well-known/oauth-authorization-server`
     returns 404 too.
6. **Claude (org owner):** Organization settings → Connectors → Add custom
   connector. Name it "aikyam jobs (team)", URL `https://mcp.aikyamjobs.org/mcp`.
   Leave the OAuth client ID/secret empty (Claude registers itself).
7. **Each person:** in Claude, Settings → Connectors → aikyam jobs (team) →
   Connect, enter their work email, then the code from their inbox. In the
   connector's tool permissions, set `apply_changes` and `revert_changes`
   to ask for approval every time.

To remove someone: delete their email from `MCP_ALLOWED_EMAILS` and restart,
or block their Strapi admin user. Either cuts them off on their next call.
To end one sign-in: Content Manager → MCP session → set `revoked` to true.

The connector is completely off (404 everywhere) while any of those env vars
is missing or invalid; the startup log says which.

## Local testing

```
MCP_PUBLIC_URL=http://localhost:1337/api/team-mcp \
MCP_ALLOWED_EMAILS=<your local admin email> \
MCP_LOG_LOGIN_CODES=true \
TELEGRAM_BOT_TOKEN= TELEGRAM_STAFF_CHAT_ID= MAILGUN_API_KEY= \
npm run develop
```

`MCP_LOG_LOGIN_CODES=true` prints sign-in codes to the log (ignored when
`NODE_ENV=production`). `MCP_GATEWAY_SECRET` is optional locally; if you set
it, send it as the `X-Team-MCP-Gateway` header. Blank the Telegram and Mailgun keys so a local test
never posts or emails for real. Back up `.tmp/data.db` first if you'll apply
changes.
