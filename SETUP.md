# Set up the Austin home finder in ChatGPT

This guide gets the home finder running on your computer and working inside ChatGPT. It takes about 15 minutes.

You'll do four things:

1. Get a free listings key from Repliers.
2. Run the server on your computer.
3. Open a public tunnel to it, so ChatGPT can reach your computer.
4. Add it to ChatGPT as a plugin.

## What you need

- **Node.js 20 or newer.** Download it from [nodejs.org](https://nodejs.org) (pick the LTS version). To check your version, run `node -v`. It should print `v20` or higher.
- **Git**, to download the code. Get it from [git-scm.com](https://git-scm.com).
- **A tunnel tool.** Use one of these:
  - **cloudflared** (free, no account): [install guide](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/). On Windows you can run `winget install --id Cloudflare.cloudflared`. On a Mac, run `brew install cloudflared`.
  - **ngrok** (free account): [ngrok.com/download](https://ngrok.com/download).
- **A ChatGPT account.** The free plan works.

## 1. Get a Repliers API key

1. Sign up at [repliers.com](https://repliers.com) and choose the free **Preview** plan. You don't need a credit card.
2. Copy your API key from the Repliers dashboard.

The Preview plan uses sample listings based on real MLS data, refreshed monthly. That is enough for this demo.

## 2. Download and start the server

Open a terminal (on Windows, use PowerShell) and run:

```bash
git clone https://github.com/squidsareevil/gpt-house.git
cd gpt-house
npm install
```

Next, create your settings file:

```bash
cp .env.example .env
```

On Windows PowerShell, use `copy .env.example .env` instead.

Open `.env` in any text editor and paste your key after the equals sign:

```
REPLIERS_API_KEY=your-key-here
```

Leave the other settings as they are. Keep `.env` private and never commit it.

Now start the server:

```bash
npm start
```

It's working when you see this line:

```
Austin home finder MCP server on http://localhost:3000/mcp
```

**Leave this terminal open.** The plugin only works while the server is running.

## 3. Open a tunnel

Open a **second** terminal and run one of these commands.

With cloudflared:

```bash
cloudflared tunnel --url http://localhost:3000
```

It prints an address like `https://random-words.trycloudflare.com`.

With ngrok:

```bash
ngrok http 3000
```

It prints an address like `https://abc123.ngrok-free.app`.

Copy that `https://...` address and **leave this terminal open too.**

To check that the tunnel reaches your server, open a **third** terminal in the `gpt-house` folder and run:

```bash
npm run check -- https://random-words.trycloudflare.com
```

Use your own address. Every line should start with `OK`. If any line says `FAIL`, see [Troubleshooting](#troubleshooting).

## 4. Add it to ChatGPT

1. In ChatGPT, open **Settings → Plugins** (or go to chatgpt.com/plugins). Select **+**, then **Add custom MCP server**.
2. Name it **Austin home finder**.
3. For **Server URL**, enter your tunnel address with `/mcp` on the end, for example `https://random-words.trycloudflare.com/mcp`.
4. For **Authentication**, choose **No authentication** and accept the warning.
5. Select **Create**. ChatGPT should list **8 tools**.

## 5. Try it

1. Start a **new chat**.
2. Type `$`, pick **Austin home finder**, and ask something like *"Help me find a house in Austin, 3 beds under 600k."*
3. Fill in the form and select **Find homes**.
4. Rate each home with ✓ or ✕, then select **Show me a new batch**. Each round learns from your ratings.
5. Open any home to see its details, or select **Just give me the full list** to see every match.

You can also type requests in the chat at any time, such as *"show my saved homes"* or *"I don't care about a yard anymore."*

## Every time you come back

- Start the server again with `npm start`, and start the tunnel again.
- **Free tunnel addresses change every time you restart the tunnel.** If yours changed, update the plugin: go to **Settings → Plugins**, open **Austin home finder**, and set the Server URL to the new address plus `/mcp`.

## After you change or update the code

1. Stop the server with **Ctrl+C**, then run `npm start` again. This rebuilds the widget.
2. In ChatGPT, go to **Settings → Plugins**, open the plugin, and select **Refresh tools**.
3. Start a **new chat**. Old chats keep the old version.

## Troubleshooting

**`npm run check` says it couldn't reach the address, or `/health` returned an error page**
The tunnel isn't running, or the address has changed. Restart the tunnel, copy the new address, and run the check again. Then update the plugin's Server URL.

**ChatGPT says it can't connect, or the plugin shows no tools**
Make sure the Server URL ends in `/mcp` and matches your current tunnel address. Watch the `npm start` terminal: every request from ChatGPT prints a `[mcp] ...` line there. If no lines appear, ChatGPT isn't reaching your computer. Check the tunnel.

**ChatGPT still shows the old version after an update**
Restart `npm start`, select **Refresh tools** in the plugin settings, and start a new chat.

**"Couldn't open…" or "This app timed out" in the chat**
Usually ChatGPT is showing an older version of the widget. Select **Refresh tools** and start a new chat.

**Searches fail, or no homes show up**
Check that `REPLIERS_API_KEY` in `.env` is set, then restart `npm start`. To confirm, open http://localhost:3000/health in your browser. It should show `"repliers_key_set": true`.

**`npm install` or `npm start` fails with syntax errors**
Your Node.js is too old. Run `node -v`, and if it shows lower than `v20`, install the current LTS version from [nodejs.org](https://nodejs.org).

**Port 3000 is already in use**
Set `PORT=3001` in `.env`, and point your tunnel at it as well: `cloudflared tunnel --url http://localhost:3001` or `ngrok http 3001`.

ChatGPT sometimes renames its menus. If a step above doesn't match what you see, follow OpenAI's guide: [Connect from ChatGPT](https://developers.openai.com/apps-sdk/deploy/connect-chatgpt).
