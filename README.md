# LMC Games

[Open LMC Games](https://lmcgames.com). Select a game to play fullscreen. The small arrow in the top-left corner returns to your library. Browsers that block fullscreen use the whole tab.

## Give a guest access to every game

1. Sign in as the owner and open **Passwords → Add guest code**.
2. Pick a public label, such as Playtesters. Choose a unique guest code of 8 to 128 characters and enter it twice. Longer codes are harder to guess.
3. Select **Create guest code**, then **Download members.json**. Replace [members.json](members.json) at the root of the site and commit the change to `main`. Use the latest download if you made several changes.
4. Once the site updates, give your guest only the passphrase. They can enter it directly on the [homepage](https://lmcgames.com) in any supported browser. The code opens the current library and new games prepared while the guest is enabled.

Use **Change code**, **Disable**, **Enable** or **Remove** under **Passwords**. Publish the updated directory after each batch of changes. You can also replace an older generated guest key with a passphrase using **Change code**. Enabling a guest includes games added while they were disabled. No existing game files need to be replaced.

## Set up a short owner password

1. On a trusted device, select **Set up a short password**. Choose your private text file or paste your full access code once.
2. Enter your own password twice. Six or more characters work, including a six-digit PIN. A longer, unique password offers more protection on shared devices.
3. Select **Save and enter arcade**. Next time, enter just your short password. Each browser needs its own setup. Keep your private file safe for new devices or if you clear site data.

To change your password, sign out and select **Manage short password**. Use the private file again if you forget the password. Multiple players can set up separate passwords in the same browser. Choose the player on the sign-in screen. **Forget this player** removes that browser's saved access.

The short password protects an encrypted copy of your access code in browser storage. The site uses a fresh salt, PBKDF2 with SHA-256 and 600,000 iterations, AES-GCM and a separate non-exportable browser key. Keep your private file off the public site. Anyone with that file can sign in directly.

If you replace your owner key, keep the new private file safe and publish the updated directory. You will need to set up your short password again.

## Add a game

1. Sign in as the owner using your short password or private owner code. Refresh after publishing access changes so the latest list of guests is included.
2. Select **Prepare a game** or **Add game**. Choose your self-contained HTML file. Check the suggested title, description and genre. Choose a cover or keep the fallback. You can also feature a game at the top of the library.
3. Select **Encrypt & download**. Your browser generates an encrypted file ending in `.lmc`. Only this file is intended for publication.
4. Open the [games folder](games/), select **Add file** and **Upload files**, then commit the downloaded file to `main`. Keep the generated filename. The catalogue updates automatically after the site rebuilds. Refresh the homepage after publication.

You can upload a new version with its generated filename. Each file has its own catalogue entry. To show only the latest version, remove the old encrypted file when you publish the new one.

**Never upload original game HTML, artwork, private keys or password notes.** This repository is public. Deleting a file from the current release does not remove earlier versions from history.

## What stays private

The browser derives guest keys locally using PBKDF2 with SHA-256 and 1,000,000 iterations, a random site salt and HKDF with a unique guest ID. The public directory contains labels, IDs, enabled flags, public keys, derivation settings and encrypted game keys. Anyone with the directory could test guesses offline, so use a strong, unique passphrase. Never put the passphrase in a label. Keep the owner file private.

The browser reads a private access code locally. It uses the matching X25519 public key to identify the member. The code is never sent to the site. Each package has a fresh AES-GCM content key wrapped for enabled public keys using X25519 and HKDF. The encrypted title, description, image and compressed game open only with an included private key. The browser keeps session data in memory. Reloading locks the page. Browsers and extensions may still offer to save codes.

This is a static site. Visitors can download encrypted files. Disabling a code denies normal sign-in and excludes it from future exports, but cannot revoke copies or past access to content encrypted for that code. Authorised players can inspect what they play. Your repository permissions control who can publish updates. Keep those permissions restricted.

## File support

Use modern browsers with Web Crypto and Compression Streams. Games should fit in one HTML file with JavaScript, styles, images and sound included. Game files are limited to 24 MiB. Cover images can be JPG, PNG or WebP up to 12 MiB. The browser creates a 480 × 270 WebP preview. It reads cover data separately from the game on hosts that support byte ranges. The sandbox isolates games from the main page, storage and external scripts. Test your game with **Preview** before publishing it.

Every published game can use PeerJS, the six room discovery relays, two MQTT fallback brokers and two WebTorrent trackers listed in the player. The trackers help WebRTC players find each other. The filename and game title have no effect on multiplayer access. Games must include their own multiplayer implementation. A game that uses another server may need that server added to the player's connection rules.

Local previews keep their narrower PeerJS permissions. To test multiplayer, launch the published version from the library, create an unlisted room and join it from a second signed-in session.

## Development

The static entry is [index.html](index.html). Publish `main` from its root with a Jekyll-compatible build. The template [catalog.json](catalog.json) lists the encrypted game filenames. Keep the template and [domain file](CNAME) in place. Opening the source file from disk will not process the template.

A separate Node.js 24 server implementation is retained for private, server-backed deployments. It uses a different password database and accepts raw HTML only from a private source tree. Never put raw games in this public repository. For an isolated local copy, run `npm install`, `npm test` and `npm run dev`. This development mode has its own setup process. It does not modify the public access file.
