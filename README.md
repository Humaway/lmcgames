# LMC Games

A private, password-protected browser arcade. The library starts empty. The homepage loads titles, descriptions and optimised thumbnails from the games in this repository. Play opens an isolated player over the library and leaves the homepage URL unchanged.

## Connect a private GitHub repository

Keep the repository **private**. Anyone with repository access can see the original game files. GitHub Pages alone cannot run this application's server-side access checks. Do not enable Pages, share a public download folder or deploy the repository as a static site.

1. Put the **contents** of the unpacked project at the root of a private GitHub repository. The root must contain `package.json`, `render.yaml` and the `games` folder. If these are already there, skip this step.
2. The included [Render Blueprint](https://dashboard.render.com/blueprints) is one hosting option. Choose **New Blueprint Instance**, connect that repository and use your default branch. The blueprint selects a paid Starter web service and a 1 GB persistent disk in Singapore. Check the displayed charges before creating anything. Self-hosting instructions are below.
3. Set **LMC_SETUP** in the hosting dashboard to a unique, random one-time setup code of at least 16 characters. The blueprint creates **LMC_KEY**, a separate server secret. Keep that key private and stable. Neither value belongs in the repository.
4. Once the deployment is live, open its HTTPS address. Enter the setup code and choose your own, different owner password of at least 12 characters. First setup is allowed once. Remove LMC_SETUP from the host after setup. Save the owner password securely.
5. Select **Passwords** to add a named password for a guest or group. Guests sign in with just their password. Change, disable, re-enable or remove a guest password here. Keep the owner password to yourself.

If you add a custom domain, finish DNS and HTTPS setup with your host, then set **LMC_ORIGIN** to the exact public origin, such as `https://games.example.com`, and redeploy. Only that hostname is accepted. On Render the default is the service's HTTPS URL.

## Upload games

On GitHub, open **games**, select **Add file** and **Upload files**, then commit to the connected branch. Each push triggers a build on the connected service. Refresh the homepage once the deployment succeeds. To remove a game, delete its files and commit again.

| File | What the site uses |
| --- | --- |
| `games/Orbit.html` | A self-contained game. Its HTML title becomes the name. The filename is the fallback. |
| `games/Orbit.webp` | Optional cover. JPEG and PNG work too. Use a landscape 16:9 image. |
| `games/Orbit.json` | Optional overrides for the card. |

You can instead use `games/orbit/index.html`, `games/orbit/cover.webp` and `games/orbit/game.json`. Game folders also recognise a cover named `thumbnail`. Each game needs a unique filename or folder name. Keep existing assets inline in the HTML.

Example optional metadata

```json
{
  "title": "Orbit",
  "description": "Steer between the stars and make it back to base.",
  "genre": "Arcade",
  "featured": true
}
```

Only the first featured title appears in the large banner. Without JSON, the builder reads the HTML title and description meta tag, or local Open Graph metadata. A `thumbnail` value in JSON may specify a relative image. Missing art gets an automatic pixel landscape. No external images are fetched. The build generates 480 and 960 pixel WebP images with versioned names. The browser selects a size and lazy-loads lower rows. Authenticated requests can reuse cached thumbnails after revalidation.

Choose **Preview a game** to try an HTML file from your own device without publishing or uploading it. Only preview files you trust. The private ChatGPT preview and any separate GitHub deployment have independent libraries and passwords.

## Supported games and limits

- Single-file HTML with inline JavaScript, CSS and embedded assets. Maximum 24 MiB per HTML, 12 MiB per image, 36 megapixels and 64 KiB per JSON file. Use a current browser with Compression Streams support.
- The sandbox has an opaque origin. It blocks access to the parent page, cookies, normal browser storage, outside network resources and linked local files. Games depending on localStorage, CDN scripts, separate resource folders or an online server need adaptation first.
- Only allow trusted contributors to upload games and commit code. The player requests a compressed package after sign-in. Raw HTML URLs are never served. Someone authorised to play can still inspect or copy content received by their browser. Keep truly private game logic on a server.

## Test on your computer

Install Node.js 24 and run the following commands from the project folder.

```sh
npm install
npm test
npm run dev
```

Open the local URL printed in the terminal. Local mode listens on 127.0.0.1 and lets you create a separate local owner password. It has its own database. Do not expose this development server publicly. Re-run the development command after changing files.

## Self-host with Node.js 24

Run `npm install`, then `npm run build`. Configure the variables below on the server and run `npm start`. The production process listens on loopback by default. Use an HTTPS reverse proxy that preserves the correct Host header, forwards requests only to this application and never serves project files from disk. Block direct public access to the Node port. Link your host's build to your private branch to deploy changes on push.

| Variable | Production setting |
| --- | --- |
| LMC_ORIGIN | Exact HTTPS origin. Automatically provided through RENDER_EXTERNAL_URL on Render. |
| LMC_KEY | Stable random server secret of at least 32 characters. Use a secret store. |
| LMC_SETUP | A separate random setup code of at least 16 characters for the first sign-in only. |
| LMC_DATA | Private, persistent, writable directory for SQLite. Back it up with the server key stored separately. |
| PORT | Internal service port. Default 3000. |

## Security and recovery

The production Node server uses scrypt with N = 131072, r = 8 and p = 1. A secret-keyed salt is derived for each distinct password so password-only lookup needs one slow operation. No stored password, verifier or key is sent to the browser. Never log request bodies or enable analytics on password inputs. The app requests no autofill and clears submitted fields. Browsers and extensions control save prompts. A person can inspect the password they type on their own device.

Sessions use random, HttpOnly, SameSite=Strict cookies with Secure in production and an eight-hour server expiry. Failed sign-ins are rate limited. Self-hosted deployments outside Render share a rate bucket by default. Changing or disabling a password invalidates its sessions on the server immediately. Open tabs check again every 30 seconds and on return. This cannot recall data already received. Changing the owner password signs out every owner session.

Losing LMC_KEY or the owner password requires an administrative reset. To reset all access, stop the service, back up the private data directory, set a fresh one-time setup code and point LMC_DATA at a **new empty persistent directory**. Restart, set a new owner password and recreate guest access. Games remain in the private repository. Do not commit databases, host secrets or the generated dist folder.
