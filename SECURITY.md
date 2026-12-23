# Security policy

This is for **DA Notesnook Unofficial**, Digital Archon's fork of Notesnook for the Linux desktop.

## Reporting a vulnerability

Please email **jason@digitalarchon.com.au** with the details and, if you can, steps to
reproduce. Don't open a public issue or pull request for a vulnerability.

You'll get a reply as soon as I can manage. This is a small project with no bug bounty, but
reports are taken seriously and credited in the fix unless you'd rather not be named.

**If Notesnook's own app has it too,** it belongs to its makers, Streetwriters
(support@streetwriters.co): only they can fix it for everyone. Tell me as well, as this fork may be
able to fix it here sooner. If you aren't sure whose it is, just write to me.

## Supported versions

The fork is in beta. Only the latest release (or `master`) gets fixes. The app never looks for new
versions itself: [Before you use it](packaging/README.md#before-you-use-it) says how to hear of them.

## What's in scope

Anything that breaks one of the fork's promises, as
[docs/security-and-privacy.md](docs/security-and-privacy.md) sets them out, for example:

- the app contacting anything that page doesn't list, using plain http beyond this computer, or
  sending telemetry, usage statistics or a crash report of any kind;
- an AI tool reading or changing a note its access profile doesn't give it, one in the vault or in
  the trash, or getting a change made without the question its profile asks for;
- another user of the computer, or a web page, reaching the access for AI tools, or a program
  using it without a key;
- version history leaving the computer unencrypted, being taken in from a computer that isn't
  signed in to your account, or reaching Notesnook's server;
- through Tor, a computer you haven't added, or have removed from the list, being let in;
- the text of a locked note, or of an old version of it, readable without the vault's password, or
  its files shown or saved by the app without asking for it, beyond the limits
  [the page names](docs/security-and-privacy.md#the-vault);
- a crafted file in the shared folder, a backup or a note doing more than being read and shown;
- the app starting without Chromium's sandbox when you haven't chosen that;
- a release's AppImage that doesn't rebuild byte for byte from its tag, or that contains
  something its source doesn't.

Weaknesses in what the fork uses (Electron, Tor and so on) should go to those projects, though a
heads-up is welcome if the fork can work around them.

## Problems that aren't vulnerabilities

Open an [issue](https://github.com/DigitalArchon/notesnook-versioningsync/issues). Issues are
public, so leave out anything private.
