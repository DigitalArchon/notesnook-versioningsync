> [!IMPORTANT]
> **This is an unofficial fork of Notesnook, made by Digital Archon.** It is not made, endorsed or
> supported by Streetwriters, the makers of Notesnook. Please report problems with it
> [here](https://github.com/DigitalArchon/notesnook-versioningsync/issues), not to them.
>
> **It is a beta.** It works with your real Notesnook account, so what you change or delete in it changes on
> your phone too. Please read [Before you use it](packaging/README.md#before-you-use-it) first.
>
> It adds optional features to the Linux desktop app, each with a switch in **Settings > DA Config**.
> The first two are on from the start, the others are off until you turn them on:
>
> - **Clearer lists:** large bold titles that wrap, a two-line preview, and a line between items;
> - **Clearer search results:** each note on its own, its matches indented under a large title;
> - **Fuller version history:** also keeps versions of edits made on your phone and other devices, one
>   for every five minutes of editing. This computer has to be on to receive them;
> - **Version history synced between your computers,** encrypted, never through Notesnook's server:
>   either through any folder you share between them (DA Drive, Syncthing, Dropbox, a network share),
>   or directly from one to the other through Tor, with nothing else to install or set up. All of them
>   have to be signed in to the same Notesnook account;
> - **Local access for AI tools (MCP):** Claude Code, Jan, LM Studio, Cherry Studio, Open WebUI and
>   others can work with the notes you choose, down to single ones, and no others. By default you are
>   asked before each change. Earlier titles and text can be restored while their versions are
>   in history. The app itself has no AI in it.
>
> With every switch off it works as Notesnook does, except that:
>
> - it is an app of its own, **DA Notesnook Unofficial**, with its own data folder, so you can use it beside
>   the official app ([how to bring your notes over](packaging/README.md#beside-the-official-app));
> - it never updates itself: new versions are new AppImages, from this repository's releases;
> - it starts in dark mode, until you choose otherwise;
> - theme updates are only looked for in the theme store, and applied only when you choose;
> - signed out, it doesn't check the connection with Notesnook's server. Only the sign-in screen asks which
>   server it is ([everything it contacts](docs/security-and-privacy.md#what-it-contacts));
> - installing a theme doesn't send your user ID;
> - a new vault password goes to all locked notes at once or to none. If it was changed on another device,
>   the vault locks here as soon as the app hears of it, and what you typed last is saved once you unlock it.
>   A note left with an earlier password gets the present one when you open it with the earlier one;
> - old versions of a locked note follow the vault: they get its new password too, and locking a note on another
>   device removes its readable versions here. Deleting a note for good there removes all of them;
> - files that are only in locked notes are shown and saved from the list of attachments only once the vault is
>   open;
> - a short vault password has to be confirmed, and the app says
>   [what the vault doesn't lock](docs/security-and-privacy.md#the-vault);
> - logging out asks first when something isn't saved yet, or the backup you chose to make has failed;
> - closing the app saves what you typed last, and asks first if something can't be saved;
> - a note open in several tabs, restored from a version or opened from the search shows its latest text, and
>   never takes the place of something you typed that isn't saved yet;
> - a backup has its final name only once the disk or network share has taken all of it. If some of your files
>   couldn't be downloaded for it, you are told which, and restoring a file never removes one that works before
>   the new one is there. Restoring a full backup works while you are signed in, also when its files aren't
>   on this computer;
> - automatic backups start when you turn them on, not at the next start;
> - a file that only notes with *Sync off* use isn't uploaded, and a reminder made from such a note isn't
>   synced either. Such a note stays as it is when another device that hasn't heard of it changes or
>   deletes its own copy;
> - a note deleted on another device while you were writing in it isn't brought back: you are offered a
>   separate copy, with *Sync off*;
> - restoring a version gives the text you were shown, even if another computer has changed it since, and
>   a locked note stays locked;
> - every unsaved edit in a very large note is marked as one, and saved when you close its tab;
> - spell-check dictionaries are fetched over HTTPS, from Notesnook's server and never from Google.
>
> It is released only as an AppImage, whose build anyone can
> [reproduce and check](packaging/README.md). [Security and privacy](docs/security-and-privacy.md) says what
> it contacts, and what it keeps where. Everything below is Notesnook's own README.

<p align="center">
<img style="align:center;" src="./resources/icon.png" alt="Notesnook Logo" width="100" />
</p>

<h1 align="center">Notesnook</h1>
<h3 align="center">An end-to-end encrypted note taking alternative to Evernote.</h3>
<p align="center">
<a href="https://notesnook.com/">Website</a> | <a href="https://notesnook.com/about">About us</a> | <a href="https://notesnook.com/roadmap">Roadmap</a> | <a href="https://notesnook.com/downloads">Downloads</a> | <a href="https://twitter.com/@notesnook">Twitter</a> | <a href="https://discord.gg/5davZnhw3V">Discord</a>
</p>

## Overview

Notesnook is a free (as in speech) & open-source note-taking app focused on user privacy & ease of use. To ensure zero knowledge principles, Notesnook encrypts everything on your device using `XChaCha20-Poly1305` & `Argon2`.

Notesnook is our **proof** that privacy does _not_ (always) have to come at the cost of convenience. We aim to provide users peace of mind & 100% confidence that their notes are safe and secure. The decision to go fully open source is one of the most crucial steps towards that.

This repository contains all the code required to build & use the Notesnook web, desktop & mobile clients. If you are looking for a full feature list or screenshots, please check the [website](https://notesnook.com/).

## Developer guide

### Technologies & languages

Notesnook is built using the following technologies:

1. JavaScript/Typescript — this repo is in a hybrid state. A lot of the newer code is being written in Typescript & the old code is slowly being ported over.
2. React — the whole front-end across all platforms is built using React.
3. React Native — For mobile apps we are using React Native
4. Electron — For desktop app
5. NPM — listed here because we **don't** use Yarn or PNPM or XYZ across any of our projects.

> **Note: Each project in the monorepo contains its own architecture details which you can refer to.**

### Monorepo structure

| Name                       | Path                                               | Description                                                          |
| -------------------------- | -------------------------------------------------- | -------------------------------------------------------------------- |
| `@notesnook/web`           | [/apps/web](/apps/web)                             | Web client                                                           |
| `@notesnook/desktop`       | [/apps/desktop](/apps/desktop)                     | Desktop client                                                       |
| `@notesnook/mobile`        | [/apps/mobile](/apps/mobile)                       | Android/iOS clients                                                  |
| `@notesnook/web-clipper`   | [/extensions/web-clipper](/extensions/web-clipper) | Web clipper                                                          |
| `@notesnook/core`          | [/packages/core](/packages/core)                   | Shared core between all platforms                                    |
| `@notesnook/crypto`        | [/packages/crypto](/packages/crypto)               | Cryptography library wrapper around libsodium                        |
| `@notesnook/clipper`       | [/packages/clipper](/packages/clipper)             | Web clipper core handling everything related to actual page clipping |
| `@notesnook/editor`        | [/packages/editor](/packages/editor)               | Notesnook editor + all extensions                                    |
| `@notesnook/editor-mobile` | [/packages/editor-mobile](/packages/editor-mobile) | A very thin wrapper around `@notesnook/editor` for mobile clients    |
| `@notesnook/logger`        | [/packages/logger](/packages/logger)               | Simple & pluggable logger                                            |
| `@notesnook/sodium`        | [/packages/sodium](/packages/sodium)               | Wrapper around libsodium to support Node.js & Browser                |
| `@notesnook/streamable-fs` | [/packages/streamable-fs](/packages/streamable-fs) | Streaming interface around an IndexedDB based file system            |
| `@notesnook/theme`         | [/packages/theme](/packages/theme)                 | The core theme used in web & desktop clients                         |

### Contributing guidelines

If you are interested in contributing to Notesnook, I highly recommend checking out the [contributing guidelines](/CONTRIBUTING.md). You'll find all the relevant information such as [style guideline](/CONTRIBUTING.md#style-guidelines), [how to make a PR](/CONTRIBUTING.md#opening--submitting-a-pull-request), [how to commit](/CONTRIBUTING.md#commit-guidelines) etc., there.

### Support & help

You can reach out to us via:

1. [Email](mailto:support@streetwriters.co)
2. [Discord](https://discord.gg/5davZnhw3V)
3. [Twitter](https://twitter.com/notesnook)
4. [Create an issue](https://github.com/streetwriters/notesnook/issues/new)

We take all queries, issues and bug reports that you might have. Feel free to ask.

## Additional Resources

- [Migrating & Importing your data from other apps — Importer](https://notesnook.com/help/importing-notes)
- [Privacy policy](https://notesnook.com/privacy) & [Terms of service](https://notesnook.com/terms)
- [Verify Notesnook encryption claims yourself — Vericrypt](https://vericrypt.notesnook.com/)
- [Why Notesnook requires an email address?](https://blog.notesnook.com/why-notesnook-requires-an-email-address/)
