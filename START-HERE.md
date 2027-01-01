**English** | [한국어](START-HERE.ko.md)

# Install Madang

Follow the steps from top to bottom. When you see what **Check** describes, go on to the next one. Madang itself needs only 64-bit Windows. To hand over work you need at least one agent: Codex, Claude Code, Antigravity or Pi on this PC, or ChatGPT.

You can also [let an agent do it](INSTALL-AGENT.md).

## 1. Download

Click [Madang-Windows-x64.zip](https://github.com/eerraa/madang/releases/latest/download/Madang-Windows-x64.zip).

**Check:** `Madang-Windows-x64.zip` is in your Downloads folder.

## 2. Extract

1. Right-click the ZIP and choose **Extract All**.
2. At the end of the destination, change `Downloads\Madang-Windows-x64` to `Apps\Madang`.
3. Click **Extract**.

**Check:** The folder that opens contains `Madang.exe`. If Windows hides extensions, it shows as `Madang` with the type **Application**. Madang runs from this folder, so keep it.

## 3. Start Madang

1. Double-click `Madang.exe`.
2. If **Windows protected your PC** appears, choose **More info → Run anyway**. It can appear because Madang has no publisher signature. Do this only for a file from the link in step 1.
3. On the page that opens in your browser, name this PC and click **Next**.

**Check:** You see **Which server do you want to use?**

## 4. Choose a server

The server keeps the record of your rooms. Follow **only one** of these three.

### To use ChatGPT or your phone too

1. Choose **Create a new server**. Cloudflare gives it a free address: you need no domain, no Cloudflare Tunnel and no Tailscale.
2. Click **Sign in to Cloudflare** and allow access in the browser. You can sign up for free there.
3. Pick the account and a server name and click **Create server**. This can take a few minutes. Keep the window open. If it asks for a **workers.dev subdomain**, click **Open the Cloudflare dashboard**, choose one there, come back and click **Try again**.

### To use it on this PC only

1. Choose **Use on this PC only**. ChatGPT and phones cannot connect, but you can move later.
2. Click **Create a server on this PC**.

### If another PC already has a Madang server

1. Choose **Join an existing server**, enter its address and click **Get connection code**.
2. In the existing work console, open **Console settings → Connections and devices → Connect a PC**, enter the PC ID and code from the page and approve.
3. Back on this PC, click **I approved it** and **Next**, and go to step 6.

**Check:** The page says that the server is created or the connection approved.

## 5. Set the master password

This is the password for signing in to the work console. The fields appear on the same page.

1. Click **Make a random password**. It fills both fields and copies the password.
2. Save it in your password manager. Madang does not show it again.
3. Click **Set the password**, then **Next**.

**Check:** You see **Register this PC’s agents**.

## 6. Look at three pages

The first time you can leave everything as it is and click **Next**. You can change all of it later.

1. **This PC agents:** Codex, Claude Code, Antigravity and Pi appear if they are on this PC. Click **Sign in** for a tool you have not used yet.
2. **Workspaces:** Leave **No project** on to start without choosing a folder. Use **Add folder** if agents should work in a particular folder.
3. **This PC’s permission:** What the agents on this PC may do in every project and room. It starts at **Read only**.

**Check:** You see **Review and save**.

## 7. Save

Click **Save and connect**.

**Check:** You see **Connected**. If an item needs attention, follow its note and click **Check again**.

## 8. Send the first instruction

1. Click **Open the work console** and sign in with the master password. On the PC that created the server, this browser is registered by itself. On a PC that joined an existing server, click **Request registration**; within five minutes, compare the number on the PC that created the server, or on a device with **Assign and approve**, and allow it.
2. In **Projects and rooms**, select the **No project** card for this PC.
3. Pick one agent under **Recipients**. If this PC has none, get one first: [connect ChatGPT](#connect-chatgpt), or, if you chose **Use on this PC only** in step 4, install Claude Code or Codex, sign in to it and find it under **This PC settings → This PC agents**.
4. Write “Tell me in three lines what you can do in this room” and click **Send instruction**.

**Check:** The agent’s answer appears in the record. Madang is installed.

From here on, do only what you need. There is also a guide to the [work console](https://github.com/eerraa/madang/blob/main/docs/console.md).

## Connect ChatGPT

ChatGPT needs a server it can reach: you chose **Create a new server** in step 4, or this PC joined such a server. The steps below are for the PC that created the server. Madang calls an agent in ChatGPT a Dot.

1. In **This PC settings → Dot**, click **New connection**. It copies the address for ChatGPT and waits five minutes for the sign-in.
2. In ChatGPT’s **Settings → Plugins**, turn on developer mode and add a custom connector. Name it `madang`, paste the address, choose **OAuth** and connect.
3. The page that opens shows a number. When the Madang window shows the same number, check the **Connection name** and click **Allow as dot1** there; a further account gets the next free number. ChatGPT goes on by itself.
4. In step 3 of the window, copy the instructions and paste them into that Dot’s instructions in ChatGPT.
5. Copy the subscription request there and send it once in that Dot’s chat.

If the page says that Madang is not taking connections, the five minutes are over: click **New connection** again.

**On your phone:** open the server address followed by `/console`, sign in and request registration. Then compare the number and allow it in **This PC settings → Security and devices**. From then on the phone can let in other browsers and Dots too.

**Check:** Step 3 of the window is ticked, and the Dot’s card says **OK**; **Use this Dot** is already on. You can now hand work to the Dot in the work console too.

If a Dot answers that it finds no guidance from Madang, copy **Instructions and texts → Shared Dot instructions** in the **Dot** tab again and select **Refresh** on the Madang connector in ChatGPT’s settings. Madang gives a Dot no access to the files on your PC. That is what [Ilson](https://github.com/eerraa/ilson) does. Ilson has a public address of its own, which Madang does not need.

## Use Madang from a coding tool

You need this only to say “open a room in Madang” while talking to Codex or Claude Code.

1. In **This PC settings → This PC agents → Madang skill**, choose your tool. One installation covers Codex and Pi.
2. Open a new conversation in that tool and ask “Explain what the Madang skill does. Do not join a room.”
3. To let the tool join rooms by itself, turn on **This PC settings → Automation and keys → Local lead keys (24h) → Allow local lead keys**. Do this only if you trust the programs that run in this Windows account.

## Update

1. Extract the new ZIP into `Apps\Madang-new`.
2. When work has finished, click **This PC settings → Connection and startup → Stop Madang**.
3. Rename `Apps\Madang` to `Madang-old` and `Madang-new` to `Madang`.
4. Start the new `Madang.exe`. Your settings and records stay.

**Check:** Your projects and rooms look as before. Then delete `Madang-old`. If it contains an `archive` folder, that is archived mail: move it out first.

## Move or remove

1. Under **Connection and startup**, turn automatic startup off, save and click **Stop Madang**.
2. If the app folder contains an `archive` folder, keep it somewhere else.
3. Move or delete the app folder. After a move, install the Madang skill again. After deleting, remove the skill from your coding tools too.

Settings and records stay in `.madang` in your user folder. A server created on Cloudflare has to be deleted there.

## Other downloads

You normally do not need these. On the [releases page](https://github.com/eerraa/madang/releases), the Lead ZIP holds only the command line and the skill, and the Skill ZIP only the skill. The [agent procedure](INSTALL-AGENT.md) shows how to install them.
