# DA Notesnook Unofficial

> [!IMPORTANT]
> **This is an unofficial fork of Notesnook for the Linux desktop, made by Digital Archon.** It is not made,
> endorsed or supported by Streetwriters, the makers of Notesnook. Please
> [report problems with it here](#report-a-problem), not to them.

> [!WARNING]
> **Public beta: expect bugs.** It has been tested, but hardly anyone has used it day to day yet. It works with your
> real Notesnook account, so what you change or delete in it, or what a bug does, reaches your phone too. Make a full
> backup first, and don't rely on it yet for notes you can't afford to lose. Please read
> [Before you use it](packaging/README.md#before-you-use-it) before you sign in.

It opens the same notes as Notesnook's own apps, with the same account and encryption. It adds easier lists and
search, a fuller version history that your computers can share, and access for AI tools to the notes you choose.

[What it adds](#what-it-adds) · [What else is different](#what-else-is-different) · [Download](#download) ·
[Report a problem](#report-a-problem) · [Security and privacy](docs/security-and-privacy.md)

## What it adds

Each has a switch in **Settings > DA Config**. The first two are on from the start, the others are off until you
turn them on:

- **Clearer lists:** large bold titles that wrap, a two-line preview, and a line between items;
- **Clearer search results:** each note on its own, its matches indented under a large title;
- **Fuller version history:** also keeps versions of edits made on your phone and other devices, one
  for every five minutes of editing. This computer has to be on to receive them;
- **Version history synced between your computers,** encrypted, never through Notesnook's server:
  either through any folder you share between them ([DA Drive](https://github.com/DigitalArchon/DADrive),
  Syncthing, Dropbox, a network share), or directly from one to the other through Tor, with nothing else to
  install or set up. All of them have to be signed in to the same Notesnook account;
- **Local access for AI tools (MCP):** Claude Code, Claude Desktop, Cursor, VS Code, Jan, Lumo Desktop, LM Studio,
  Cherry Studio, Open WebUI and others can work with the notes you choose, down to single ones, and no others. Notes in
  the vault and the trash are never given. By default you are asked before each change, and the app lists which
  tool used which notes. Earlier titles and text can be restored while their versions are in history. The access
  profiles, which say what a tool may do, can go to your other computers with the version history. The app itself
  has no AI in it;
- **Saving chats from [DA Assistant](https://github.com/DigitalArchon/DAAssistant):** with the same access for AI
  tools, it can save a whole conversation as a note with one click, pictures included, and answer questions from the
  notes you let it read.

## What else is different

With every switch off it works as Notesnook does, except for what follows.

**The app itself**

- It is an app of its own, with its own data folder, so you can use it beside the official app
  ([how to bring your notes over](packaging/README.md#beside-the-official-app)).
- It never updates itself. New versions are new AppImages, from this repository's
  [releases](https://github.com/DigitalArchon/notesnook-versioningsync/releases).
- It is built on Electron 44, which still gets security fixes. The version Notesnook 3.4.15 uses, 37, no longer does.
- If your system blocks the sandbox that contains attacks from web content, as Ubuntu does, it asks you instead of
  starting without it ([how to allow it](packaging/README.md#the-sandbox)).
- If the system's keyring is locked, or another program keeps it busy, it says so and what to do, and asks before it
  deletes anything.
- An older version may refuse notes that a newer one has opened, as opening them could make them unreadable. It says
  so and changes nothing.
- It starts in dark mode, until you choose otherwise.

**What you type**

- Closing the app saves what you typed last, and asks first if something can't be saved. Logging out asks too, also
  when the backup you chose to make has failed.
- A note open in several tabs, restored from a version or opened from the search shows its latest text, and never
  takes the place of something you typed that isn't saved yet.
- Every unsaved edit in a very large note is marked as one, and saved when you close its tab.
- A note deleted on another device while you were writing in it isn't brought back: you are offered a separate
  copy, with _Sync off_.
- Restoring a version gives the text you were shown, even if another computer has changed it since, and a locked
  note stays locked.

**The vault**

- A new vault password goes to all locked notes at once or to none. If it was changed on another device, the vault
  locks here as soon as the app hears of it, and what you typed last is saved once you unlock it. A note left with
  an earlier password gets the present one when you open it with the earlier one.
- Old versions of a locked note follow the vault: they get its new password too, and locking a note on another
  device removes its readable versions here. All versions of a note that is in the trash here go when it is deleted for
  good there.
- Files that are only in locked notes are shown and saved from the list of attachments only once the vault is open.
- A short vault password has to be confirmed, and the app says
  [what the vault doesn't lock](docs/security-and-privacy.md#the-vault).

**Backups**

- A backup has its final name only once the disk or network share has taken all of it. If some of your files
  couldn't be downloaded for it, you are told which.
- A file you have is only replaced by a backup's once that has been read through and is whole. Restoring a full
  backup works while you are signed in, also when its files aren't on this computer.
- Automatic backups start when you turn them on, not at the next start.

**Notes with _Sync off_**

- A file that only such notes use isn't uploaded, and a reminder made from one isn't synced either.
- Such a note stays as it is when another device that hasn't heard of it changes or deletes its own copy.

**What it contacts** ([all of it](docs/security-and-privacy.md#what-it-contacts))

- It sends no telemetry, usage statistics or crash reports. Notesnook's own problem reporter is left out.
- Spell-check dictionaries are fetched over HTTPS, from Notesnook's server and never from Google.
- Theme updates are only looked for in the theme store, and applied only when you choose. Installing a theme doesn't
  send your user ID.
- Signed out, it doesn't check the connection with Notesnook's server. Only the sign-in screen asks which server it is.
- The handle between a table's columns is drawn by the app, not fetched from another site.

## Download

It is released only as an AppImage for x86-64 Linux, on the
[releases page](https://github.com/DigitalArchon/notesnook-versioningsync/releases). [The AppImage](packaging/README.md)
says what it needs, how to bring your notes over, and how to build the same file yourself and compare it with the release.

## Report a problem

The app reports nothing by itself, so a problem is only known here if you tell of it:
[open an issue](https://github.com/DigitalArchon/notesnook-versioningsync/issues/new/choose). Issues are public, so
leave out anything private. Report a security problem privately instead, as [SECURITY.md](SECURITY.md) says.

For your Notesnook account, your plan and the phone app, [Notesnook's help](https://notesnook.com/help/) is the place.

---

Everything below is Notesnook's own README.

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

> These lead to the makers of Notesnook. For the fork, see [Report a problem](#report-a-problem).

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
