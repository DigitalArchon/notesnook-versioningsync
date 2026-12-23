# DA Notesnook Unofficial: security and privacy

DA Notesnook Unofficial is a fork of Notesnook for the Linux desktop. Your account, sync and encryption are
Notesnook's own and work as in its official apps. For those, see
[Notesnook's privacy policy](https://notesnook.com/privacy) and
[Vericrypt](https://vericrypt.notesnook.com/). This page says what the fork contacts, what it adds, and where
things are kept.

The fork has no server of its own. Digital Archon receives nothing from it: no telemetry, usage statistics or
crash reports. If the app fails, the error screen can open this repository's issues page in your browser with the
error copied, and only if you choose to.

## What it contacts

Everything is over HTTPS, except connections within your own computer and through Tor.

**Without being asked:**

| What | When | Why |
|---|---|---|
| `mozilla.cloudflare-dns.com`, `dns.quad9.net` | whenever an address is looked up | Notesnook's "Use custom DNS", on by default. Look-ups are encrypted, and your provider doesn't see them, but Cloudflare or Quad9 does. Turn it off in Settings > Privacy to use your system's. |
| `api.notesnook.com/version` | when the sign-in screen is shown, which the first start does | to say which server you would sign in to |
| `dictionaries.notesnook.com` | once for each spell-check language | spell-check dictionaries |

**Signed in,** it also contacts Notesnook's servers, as the official apps do: `api.notesnook.com` (sync,
announcements and a connection check), `auth.streetwriters.co` (sign-in), `events.streetwriters.co` (tells it that
something has changed), `subscriptions.streetwriters.co` (your plan), and the storage your encrypted attachments are
kept in. If you have set servers of your own, it is those instead.

**When you do something that needs it:**

- opening the theme store: `themes-api.notesnook.com`. Theme updates are looked for only there, and applied only
  when you choose. Installing a theme doesn't send your user ID;
- pasting or clipping something with pictures from the web: `cors.notesnook.com` fetches them for you, so it sees
  their addresses. You can set another proxy in Settings > Privacy;
- a note with something embedded, such as a video: the site it is from;
- looking at the plans: `notesnook.com` and Paddle, which handles Notesnook's payments;
- publishing a note as a Monograph: `monogr.ph`. A published note leaves the encryption, unless you give it a
  password;
- syncing version history through Tor: the Tor network;
- opening an exported HTML file in a browser: `app.notesnook.com`, for its style sheet.

The app never looks for new versions of itself. Nor does it send the reports of failed connections that a server can
ask Chromium for, as Cloudflare does in front of Notesnook's. (Up to 3.4.15-1 it did, as the official app does: which
of Notesnook's addresses failed, how and when, to Cloudflare. Nothing of your notes was in them.)

## What is on your computer

In `~/.config/Notesnook DA`:

- **your notes,** in an encrypted database. Its key is kept in your desktop's keyring, such as KDE Wallet or GNOME
  Keyring. While that is locked or busy, the app can't open your notes, and says so. Without a keyring, only an app
  lock (Settings > App lock) keeps them from someone who can read your files;
- **versions,** in the same database. Those of a locked note are encrypted with the vault's password (see [The vault](#the-vault));
- **the rules for AI tools,** and a log of what they read and changed, with the notes' titles. It is in the
  database too. A tool's key is kept only as a hash;
- **for syncing through Tor,** the keys of this computer's address, and the encrypted packs it passes on;
- **debug logs** of the last seven days, not encrypted. They have what the app did, with the notes' IDs and times. An
  error in them can have more: a file's name, the words of a search that failed, or the item it was about. They leave
  your computer only if you send them to someone. You can clear them in Settings > Help and support.

Backups are in `Documents/Notesnook DA/backups`, unless you choose another folder. They are encrypted only if you turn
that on in Settings > Backup & export, for which you have to be signed in. An unencrypted backup can be read by anyone
who has the file. Notes in the vault stay locked in it, but the files attached to them don't.

An edit of a locked note that is waiting for the vault to be unlocked is only in memory. The app asks before it closes
with one, unless its app lock is on at that moment.

## The vault

It is Notesnook's own, and your phone opens the same notes with the same password. So how it encrypts can't be changed
here, and these are its limits:

- **It locks what is written in a note.** The title, tags, notebooks and reminders, and the names of attached files, can
  be read by anyone who has the app open.
- **Attached files are encrypted with your account's key, not the vault's.** This app asks for the vault's password
  before it shows or saves one that is only in locked notes. Notesnook's own apps may not, and the backups above have
  those files too.
- **Choose a long password.** Someone with a copy of your notes can try passwords quickly, so a short or common one
  can be guessed. Use 16 characters or more, such as five random words. The same goes for your account's password.
- **Old versions follow the note.** Locking a note removes its readable versions, also here when you lock it on another
  device. Changing the vault's password on this computer gives its old versions the new one. Those on your other
  computers keep the old password, unless version history is synced between them. A note deleted for good on another
  device takes its versions here along if it was in the trash here. If it never was, they stay in the database, out of
  sight: turning a note's sync off sends the very same notice, and such a note can come back.
- **While the vault is open,** its password is in the app's memory, until it locks after the time you set
  (Settings > Vault).

## Version history between your computers

Off until you turn it on. It needs your Notesnook account, but nothing of it goes to Notesnook.

- **Packs of versions are encrypted** (AES-256-GCM) before they leave the app, with a key made from your account's own
  data key. Only computers signed in to your account can read or make them. Whoever keeps the folder, or anyone else
  with access to it, sees how many computers and files there are, and their sizes and times. They can also delete
  them; that removes nothing from your computers.
- **Through Tor,** your computers talk to each other with nobody in between. The AppImage brings the Tor Project's own
  Tor, which runs only while this is on. Each computer has an address only your others can find, and both prove who
  they are. You add a computer with a code that works once.
- **A computer you lose:** remove it from the list, and sign it out of Notesnook too. One of your computers that hasn't
  been on since still syncs with it until it hears of the removal, but without the account the packs can't be read.
- A note with *Sync off* isn't part of it.
- When you change the vault's password, the versions of locked notes get the new one here, and history sync passes that
  on.

## AI tools

Off until you turn it on. The app has no AI in it, and contacts none.

- **A tool only gets what you allow,** by profile, notebook, tag or note. Notes in the vault and in the trash are never
  given, whatever the rules say. A new profile asks you before each change.
- **What a tool does with a note is up to that tool.** If it uses a model on someone's server, the notes it reads go
  there. Give such a tool only what you would paste into it yourself.
- **Only programs on this computer can connect,** with the key you gave them: through a socket only your user can open,
  or, with a second switch, at `127.0.0.1`.
- **DA Assistant connects the same way,** with a key and a profile of its own, set in the same place. It saves a
  conversation as a note when you press its button, and looks notes up when you ask it about them. It may do that
  without asking you each time, unless you turn asking on for its profile. A note it saved and you have changed since is
  never overwritten.
- With "Sync access profiles between your computers" on, profiles go to your other computers with the version history.
  A change that gives more access waits until you accept it there, unless you turn that off too.

## The sandbox

Chromium's sandbox contains an attack from something shown in a note, such as a web clip. Some systems don't allow it to
AppImages, Ubuntu among them. The app then asks, and doesn't start without it unasked.
[How to allow it](../packaging/README.md#the-sandbox)

## Limits

- This is a beta, made by a small team, and nobody outside it has audited it.
- It is based on Notesnook's own releases. A security fix there reaches this fork only with its next release, and a new
  release only once you download it.
- Someone who can run programs as your user on your computer can get at what the app can.

If you find something that isn't as this page says, please [report it privately](../SECURITY.md).
