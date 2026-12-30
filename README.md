<p align="center"><a href="https://aethertap.app"><img src=".github/readme/link-website.png" width="20%" align="top" alt="Website"></a><a href="https://aethertap.app/discord"><img src=".github/readme/link-discord.png" width="20%" align="top" alt="Discord"></a><a href="https://github.com/aethertap-app/aethertap/releases"><img src=".github/readme/link-android.png" width="20%" align="top" alt="Android app"></a><a href="LICENSE"><img src=".github/readme/link-license.png" width="20%" align="top" alt="License: AGPL-3.0"></a><a href="https://ko-fi.com/slightlyuselesscreations"><img src=".github/readme/link-ko-fi.png" width="20%" align="top" alt="Ko-fi"></a><img src=".github/readme/hero.webp" width="100%" align="top" alt="Aethertap. From deck list to print sheet. Playtest any deck before you commit to it."><a href="#install"><img src=".github/readme/install.webp" width="100%" align="top" alt="Set it up with Docker. Jump to Install."></a><img src=".github/readme/step-1.webp" width="100%" align="top" alt="1. Paste a list. Or start from a precon, or another Aethertap's share code. Or card by card using the search function."><img src=".github/readme/step-2.webp" width="100%" align="top" alt="2. Pick the art. From Scryfall or MPC Autofill, card by card."><img src=".github/readme/step-3.webp" width="100%" align="top" alt="3. Print the sheets. Your page size, bleed and cut guides, in one PDF."><img src=".github/readme/step-4.webp" width="100%" align="top" alt="4. Play the deck. Life, counters, commander damage and turns for 2 to 6 players."><img src=".github/readme/step-5.webp" width="100%" align="top" alt="5. See your game statistics. Win rate, streak, commanders, and how you went out."><img src=".github/readme/end.webp" width="100%" align="top" alt="Free and open source. Works offline, changes sync later. Safe sign-in with two factor and passkeys. Automated and encrypted backups. Print sheets are for personal playtesting only."></p>

> [!WARNING]
> Aethertap is ready to use. But it is by no means fully complete. Bugs and other issues come up daily that I will need to address, as are new ideas and features to implement. You can still use it, but expect rapid development.

<details>
<summary>What it does, in words</summary>

- **Decks:** build them card by card, paste a list, start from a precon, or import a friend’s Aethertap share code. See the mana curve, card prices, bracket and combos.
- **Prints:** lay a deck out on sheets with your own page size, bleed and cut guides, choose the proxy art for each card, and export a PDF from a desktop browser.
- **Live game:** life, counters, turns and timers for the whole table. Finished games are kept with their statistics. *So you know which commander lets you down the most, and which friend to stop inviting.*
- **News and spoilers:** follow MTG news outlets through their RSS feeds. Open the cards an article mentions and import its decklists without leaving Aethertap. The newest card spoilers wait on `Home`, and the rest are one tap away in `Search`.
- **Accounts:** add your friends, give them roles, and protect sign-in with two factor and passkeys.
- **Backups:** automated and encrypted backups of your server.
- **Android app:** the same Aethertap on phones and tablets. Away from your server, you can still open what the app has kept and edit your decks. Changes sync later.

</details>

## Install

You need a machine with Docker. Save this as `compose.yaml` in an empty folder:

```yaml
services:
  aethertap:
    image: ghcr.io/aethertap-app/aethertap:latest
    environment:
      # The user that owns the data folder. Run `id` to see yours.
      PUID: 1000
      PGID: 1000
      # The time zone: the log's times, a backup's name and the month a game counts in.
      TZ: Etc/UTC
      # The IP address of your reverse proxy. Leave it empty if you have none.
      AETHERTAP_PROXY: ""
    ports:
      - "8380:8380"
    volumes:
      - ./data:/data
    cap_drop: [ALL]
    cap_add: [CHOWN, DAC_OVERRIDE, SETGID, SETUID]
    security_opt: ["no-new-privileges:true"]
    restart: unless-stopped
```

Then start it. The `data` folder is created for you:

```bash
docker compose up -d
docker compose logs aethertap
```

The log shows a one-time password for the first sign-in. Open `http://your-server:8380`, sign in as `admin` with it, and choose your own name and password.

### Update

```bash
docker compose pull && docker compose up -d
```

Make a backup first, in `Settings` -> `Backups`.

### On the internet

Use a reverse proxy to terminate TLS for your Aethertap server, and put its IP address in `AETHERTAP_PROXY`: Aethertap then answers only that proxy. `Passkeys` only work over https.

- **The proxy runs on the same machine:** publish the port as `127.0.0.1:8380:8380`, so nobody can go around the proxy. If every page then says "Forbidden", put the address the log says it refused in `AETHERTAP_PROXY`.
- **The proxy is a container:** give it a fixed address on a network it shares with Aethertap, put that address in `AETHERTAP_PROXY`, and remove `ports`.

Do not enter an address from the log while the port is open to other machines: with Docker it can stand for every visitor, and Aethertap would then trust all of them.

### Forgot the admin password?

```bash
docker compose exec aethertap aethertap reset-account
```

It prints a new one-time password and signs the admin out everywhere.

## Android app

For phones and tablets with Android 10 or later.

1. Download the APK from [the Releases page](https://github.com/aethertap-app/aethertap/releases) and open it on your device.
2. Type your server’s address.
3. Sign in with your Aethertap account.

Keep the app and the server on the same version. Your devices are listed in `Settings`, where you can remove one you no longer use.

You can also get it directly from [Obtainium](https://github.com/ImranR98/Obtainium), which is the recommended way to install the Aethertap Android app.

<a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://add/https://github.com/aethertap-app/aethertap"><img src="https://raw.githubusercontent.com/ImranR98/Obtainium/main/assets/graphics/badge_obtainium.png" width="164" alt="Get it on Obtainium"></a>

## Contribute

Bug reports and ideas are welcome in Issues, or join us on [Discord](https://aethertap.app/discord). Pull requests are closed for now.

Report a security problem privately through the Security tab.

## Support

Aethertap is free, and donating unlocks nothing extra. If you’d like to support it anyway:

- **Ko-fi:** [slightlyuselesscreations](https://ko-fi.com/slightlyuselesscreations)
- **Bitcoin (BTC):** `bc1q83gy5tdnt267wwr5tdjzq2n9d4r0yznp6stpez`
- **Ethereum (ETH):** `0xDf8751F392D5087B67134d2AFd8248a48aEf396A`

| Bitcoin (BTC) | Ethereum (ETH) |
| :---: | :---: |
| <img src=".github/qr-btc.png" width="180" alt="QR code of the Bitcoin address"> | <img src=".github/qr-eth.png" width="180" alt="QR code of the Ethereum address"> |

## Attributions

Aethertap wouldn’t exist without the tireless work of all its data sources:

- [Scryfall](https://scryfall.com): cards, pictures, symbols and prices
- [MPC Autofill](https://mpcfill.com): community card art
- [Commander Spellbook](https://commanderspellbook.com): combos
- [MTGJSON](https://mtgjson.com): precon decks

and its tech stack:

[Rust](https://www.rust-lang.org), [React](https://react.dev), [Tailwind CSS](https://tailwindcss.com), [Tauri](https://tauri.app), [SQLite](https://sqlite.org) and [ONNX Runtime](https://onnxruntime.ai). Art is upscaled with [Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN), and the counter symbols come from the [Mana font](https://github.com/andrewgioia/mana) by Andrew Gioia.

and the skills and plugins used to build it:

- In [Claude Code](https://claude.com/product/claude-code): [Ponytail](https://github.com/DietrichGebert/ponytail) by DietrichGebert, [Logo Design Skill](https://github.com/kaankiziltug/logo-design-skill) by kaankiziltug, and skills adapted from [Matt Pocock’s](https://github.com/mattpocock/skills)
- In [OpenCode](https://opencode.ai): [Caveman](https://github.com/JuliusBrussee/caveman) by Julius Brussee

The full list, with licenses, is in [ATTRIBUTIONS](ATTRIBUTIONS.md) and inside the app.

I urge you to look at all of these projects yourself.

## License

The code is [AGPL-3.0-only](LICENSE). Card names, text, pictures and symbols are not covered by it: they belong to their owners.

## Disclaimers

Aethertap is unofficial Fan Content permitted under the Fan Content Policy. Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC.

Print sheets are for personal playtesting only. Do not sell printed cards, pass them off as real ones, or use them in sanctioned tournaments. Wizards’ [Fan Content Policy](https://company.wizards.com/en/legal/fancontentpolicy) does not count proxies as Fan Content, so the notice above does not cover them. Wizards explains its view of playtest cards and counterfeits in [On Proxies, Policy, and Communication](https://magic.wizards.com/en/news/announcements/proxies-policy-and-communication-2016-01-14).

### Made with AI

Aethertap’s code is fully generated by AI: Claude Opus and Qwen4 wrote it. The only human effort in Aethertap has gone into its design, QoL and making sure that what came out is as close as possible to a quality project.
