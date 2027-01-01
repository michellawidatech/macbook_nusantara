# WhatsApp through Chakra — the official API, phone app kept (2026-11-30)

The chatbot goes live on the **official WhatsApp Cloud API** through
**Chakra Chat** (chakrahq.com, a Meta Business Partner), on the shop's own
number, while staff keep using the **WhatsApp Business app** on the shop's
phone. Meta calls that *coexistence*. It replaces Baileys
(`docs/whatsapp-baileys.md`), which WhatsApp does not allow and can ban the
number for. Owner decision 2026-11-30; the business was verified on Meta the
day before (domain verification on `macbooknusantara.com`).

```
Customer ─▶ WhatsApp (Meta) ─▶ Chakra pass-through ─▶ POS webhook ─▶ worker drafts
Customer ◀─ WhatsApp (Meta) ◀─ Chakra pass-through ◀───────── worker sends (Outbox)
Staff on the phone app ─▶ WhatsApp ─▶ (echo) ─▶ Chakra ─▶ POS webhook ─▶ /chat + bot pauses
```

## What the code does

- **Sending** — `WHATSAPP_TRANSPORT=chakra`. The worker builds the same Graph
  request as for Meta, and `chakraFetch` (`packages/whatsapp/src/chakra.ts`)
  sends it to
  `https://api.chakrahq.com/v1/ext/plugin/whatsapp/{CHAKRA_PLUGIN_ID}/api/{GRAPH_API_VERSION}/{PHONE_NUMBER_ID}/messages`
  with `Authorization: Bearer {CHAKRA_API_KEY}`. No `WHATSAPP_TOKEN` is
  read: Chakra holds Meta's token.
- **Photos** — Meta's `/media` upload does not pass through (Chakra support,
  2026-11-30). `chakraFetch` answers it with Chakra's
  `…/{plugin}/upload-public-media` and sends the image as `image.link` to the
  public URL it returns. Anyone holding that URL can open the photo.
- **A customer's picture** shows on /chat, fetched live through Chakra each
  time it is opened and never stored (`apps/api/src/routes/inboxMedia.ts`).
  Needs `CHAKRA_API_KEY` in **api.env** as well as worker.env. WhatsApp keeps
  it about 30 days; after that the bubble says to open it on the phone.
- **History** — only a `messages` change can become a customer message, so
  the coexistence history sync (up to 180 days) can never set the bot
  answering old chats. A
  missing key, plugin id or number id is DORMANT (replies queue, nothing
  sends, the boot log says why) — never a fall-back to another transport.
- **Receiving** — Chakra forwards Meta's own payload, signed
  `X-Chakra-Signature-256` (bare hex HMAC-SHA256 of the raw body) with the
  secret set in Chakra. The webhook accepts it with `CHAKRA_WEBHOOK_SECRET`,
  beside Meta's `X-Hub-Signature-256` / `APP_SECRET`. Nothing else changed.
- **Replies typed on the phone** (owner answer 2026-11-30) arrive as
  `smb_message_echoes`. `apps/whatsapp-webhook/src/echoes.ts` records each as
  an already-SENT outbox row (`payload.source = "phone"`), marks what it
  answered `DIJAWAB_STAF`, and closes the chat's open tasks — the same as a
  reply typed in the POS. /chat draws it **"Sent from the phone"**, and the
  bot stays out of that chat for 15 minutes (`phoneRepliesSince` in the
  worker, `botWait.staffActive.viaPhone` on /chat).
- **The 24-hour rule is Meta's again.** After 24 h of silence only an
  approved template may be sent, so the follow-ups (visit reminder, lead
  nudge) are skipped outside the window — as they always were on the Cloud
  API. Approving templates is a separate step.

### What stops working when Baileys goes

- **Edit / Unsend** on /chat — Meta's API has neither. The buttons are not drawn.
- **The "Chatbot has a problem" WhatsApp alerts** (`chatHealth.ts`) — they
  are sent through the Baileys gateway and only run while one is set. The
  sidebar notice for chats waiting on a person still works.
- **Chatbot → Settings → WhatsApp connection** (the QR card) — leave it alone.
- Broadcast lists, disappearing / view-once messages and group chats through
  the API (Meta's coexistence limits).

## Before you start — confirm with Chakra

Chakra's docs do not settle these; ask them (or test in step 6):

1. Coexistence onboarding for an **Indonesian** number on the WhatsApp
   Business app (version 2.24.17 or newer).
2. **Media upload** (`POST /{phone-number-id}/media`) works through the
   pass-through. If not, photos fail visibly in the Outbox and text still goes.
3. Which **Graph versions** the pass-through accepts. Chakra's examples use
   `v22.0`; ours default to `v25.0`.
4. That the pass-through webhook is **signed** with the Team secret.
5. That the WhatsApp account stays registered under **the shop's own** Meta
   Business portfolio (Macbook Nusantara), so the number can leave Chakra.

## Go-live, step by step

### 1. Unlink Baileys FIRST

Coexistence onboarding logs out every linked device anyway, and Baileys must
never be linked again — two senders on one number is two bots answering.

```bash
# POS → Chatbot → Settings → WhatsApp connection → Disconnect (owner), then:
sudo launchctl bootout system/local.nusantara.wa-gateway
sudo rm /Library/LaunchDaemons/local.nusantara.wa-gateway.plist
sudo sed -i '' '/^WA_GATEWAY_URL=/d;/^WA_GATEWAY_SECRET=/d' /opt/nusantara/etc/api.env
```

### 2. Connect the number in Chakra

1. Sign up at chakrahq.com (Advanced plan: ~45,000 messages a month).
2. **WhatsApp Setup → Connect** and choose the option to keep using the
   **WhatsApp Business app** (coexistence). Sign in with the Facebook account
   that administers the *Macbook Nusantara* portfolio and pick that portfolio
   — not a new one.
3. Scan the QR / confirm on the shop's phone when asked. Leave the phone app
   open for a minute afterwards; it syncs chat history.
4. Add a payment card in **Meta Business → Billing** (Meta bills messages).

### 3. Collect the four values

| Value | Where |
|---|---|
| `CHAKRA_PLUGIN_ID` | WhatsApp Setup → ⋯ → **Copy Plugin Id** |
| `CHAKRA_API_KEY` | Admin → **API keys** → new key → its access token |
| `PHONE_NUMBER_ID` | WhatsApp Setup → phone numbers → ⚙ (Meta's id) |
| `CHAKRA_WEBHOOK_SECRET` | Admin → Team → **Secrets** — make a long random one, `openssl rand -hex 32` |

### 4. Put them on the Mac mini

```bash
W=/opt/nusantara/etc/worker.env
sudo sed -i '' '/^WHATSAPP_TRANSPORT=/d;/^WA_GATEWAY_URL=/d;/^WA_GATEWAY_SECRET=/d;/^PHONE_NUMBER_ID=/d' "$W"
printf "WHATSAPP_TRANSPORT='chakra'\nCHAKRA_PLUGIN_ID='%s'\nCHAKRA_API_KEY='%s'\nPHONE_NUMBER_ID='%s'\n" \
  "<plugin id>" "<api key>" "<phone number id>" | sudo tee -a "$W" >/dev/null
printf "CHAKRA_WEBHOOK_SECRET='%s'\n" "<team secret>" \
  | sudo tee -a /opt/nusantara/etc/webhook.env >/dev/null
sudo chown _nusantara:staff "$W" /opt/nusantara/etc/webhook.env
sudo chmod 600 "$W" /opt/nusantara/etc/webhook.env
```

Never paste these into a chat, a doc or a commit.

### 5. Publish the webhook and give Chakra the URL

```bash
sudo /opt/nusantara/current/ops/whatsapp-funnel up     # prints the public /webhook URL
sudo launchctl kickstart -k system/local.nusantara.webhook
sudo launchctl kickstart -k system/local.nusantara.api
sudo launchctl kickstart -k system/local.nusantara.worker
grep -m1 'configuration loaded' /opt/nusantara/logs/worker.log   # transport: "chakra", canDeliver: true
```

In Chakra: **WhatsApp Setup → More → "Pass-through webhook URL for Meta
events"** = the printed URL (`https://…ts.net:8443/webhook`). Do **not** turn
on "message echo events for outbound messages" — the bot's own sends are in
the POS already.

### 6. Test, in this order

1. From another phone, message the shop. `/chat` shows it within seconds;
   `webhook.log` shows `webhook.wa.received`. If instead it shows
   `webhook.signature.invalid`, the secret in webhook.env and Chakra differ.
2. The bot answers. If `worker.log` shows a 4xx naming the version, add
   `GRAPH_API_VERSION='v22.0'` to worker.env and restart the worker.
3. Ask for photos ("minta fotonya"). If the Outbox row FAILS on `/media`,
   media upload does not pass through — tell Chakra; text keeps working.
4. Reply from the **shop's phone**. `/chat` shows it as "Sent from the
   phone", and the bot does not answer that customer for 15 minutes
   (`webhook.wa.phone_echo` in `webhook.log`).

## Rolling back

Baileys cannot simply come back — coexistence owns the number now. To stop
the bot, switch it off per chat on /chat, or stop the worker:
`sudo launchctl bootout system/local.nusantara.worker`. Customers' messages
still arrive and wait on /chat for a person, and staff can always answer from
the phone app.

## Where things are

| | |
|---|---|
| `packages/whatsapp/src/chakra.ts` | `chakraFetch` — the worker's rewrite |
| `apps/worker/src/config.ts` | `WHATSAPP_TRANSPORT=chakra`, `sendFetchFor` |
| `apps/whatsapp-webhook/src/signature.ts` | `verifyChakraSignature` |
| `apps/whatsapp-webhook/src/echoes.ts` | phone replies → Outbox + answered |
| `apps/worker/src/draft.ts` | `phoneRepliesSince` in the staff hold |
| `docs/chatbot-runbook.md` | the webhook, the Funnel, the doctor |
