# The AppImage

This fork is released only as an AppImage for x86-64 Linux with glibc 2.35 or newer (Ubuntu 22.04,
Debian 12, Fedora 36 and later). Make it executable, and start it. It needs `fusermount3` or `fusermount`, as
every AppImage does; without them, start it with `--appimage-extract-and-run`.

## Before you use it

This is a beta, and it works with your real notes once you sign in.

- **It is the same account.** An edit or deletion here reaches your phone and Notesnook's other apps, as it does
  between any two of them. To only try it, start with "Use offline", or with a free account made for it.
- **Make a backup first,** in the official app: Settings > Backup & export, and choose the one with
  attachments. One without them has your notes, but none of your files. A backup made while signed out isn't
  encrypted, so keep it somewhere safe.
- **You can go back at any time.** Your notes are in your account as before, and the official app and its data
  aren't touched. Only what this fork adds stays behind: the extra versions, history from your other
  computers, and the access rules for AI tools. They are on your computers only, never in your account.
- **Versions count towards your plan's limit:** 100 for each note on Notesnook's free plan. Extra versions from
  your phone and other computers are counted with the rest, and the oldest go first.
- **It doesn't update itself, or tell you of a new version.** To hear of new ones, choose Watch > Custom >
  Releases on this repository's page on GitHub. To update, replace the AppImage. Your notes and settings stay.
  An older version than the one you last used may refuse to open your notes. It then changes nothing.

## Checking a release

The build is reproducible: the same commit gives the same AppImage, byte for byte, on any machine.
So you needn't take the release's word for what is in it. With git and rootless Podman:

```sh
git clone https://github.com/DigitalArchon/notesnook-versioningsync
cd notesnook-versioningsync
git checkout <the release's tag>
packaging/build-appimage.sh build
```

Then compare the `.sha256` in `dist/` with the release's. `packaging/build-appimage.sh check` builds
twice from scratch, under different conditions, and compares the two. The first build downloads
about 1 GB and needs about 10 GB of disk and 5 GB of memory.

What makes it so:

- **Everything downloaded is pinned** in [`appimage/pins.sh`](appimage/pins.sh): the Ubuntu 22.04
  build image by digest, its packages by a dated archive snapshot, and Node.js, Yarn, Electron, its
  headers and the AppImage runtime by SHA-256. npm packages are checked against the hashes in the
  lockfiles. Notesnook's own build takes the two default themes from whatever the themes
  repository holds that day; here they come from one commit, checked by hash.
- **The build has no network.** Everything is fetched and checked first, then the container that
  builds is started without a network, so anything not pinned stops the build.
- **Time and place are taken out.** Every timestamp is the commit's, and the build fails if a build
  folder's name is left anywhere in the AppImage. `check` makes its second build under a date more
  than a year later.
- **It fails rather than differ.** Notesnook's installer carries on when one of its patches to a
  dependency can't be applied. This build allows only the three known not to matter to the app
  ([`appimage/build.sh`](appimage/build.sh) says why), and stops at any other.

## Tor

The AppImage brings its own copy of Tor, for syncing version history directly between your computers.
It runs only while that is chosen in DA Config and you have added another computer (or are adding one),
and ends with the app. It is never used for anything else.

It isn't built here. It is the Tor Project's own Ubuntu package, with the Ubuntu 22.04 libraries it
needs, unpacked as they are; [`appimage/pins.sh`](appimage/pins.sh) has their versions and SHA-256
hashes. `appimage/check-tor-debs.sh` checks those hashes against the package lists that the Tor Project
and Ubuntu sign. Their licences are in the AppImage, under `usr/share/licenses/tor`.

To use another Tor, start the AppImage with `NOTESNOOK_DA_TOR` set to its path.

## AI tools

With "Local access for AI tools" switched on in DA Config, the app writes a small script,
`~/.local/bin/notesnook-da-mcp`, for AI tools to start. It runs this AppImage with `--mcp`, which opens
no window: it only passes the tool's requests to the running app, which decides what is allowed.

## Beside the official app

This is an app of its own, **DA Notesnook Unofficial**, so you can keep the official app and compare the
two, both open at once. It has its own data folder (`~/.config/Notesnook DA`), keyring entry and backup
folder (`Documents/Notesnook DA/backups`), and leaves `nn://` links to the official app.

So it starts empty. To bring your notes over, sign in to the same Notesnook account, or, without an
account, make a backup in the official app and restore it here (Settings > Backup & export). Going back
works the same way.

## The sandbox

Electron apps contain attacks from what they display inside Chromium's sandbox. That needs user
namespaces, which some systems refuse to programs they don't know. Ubuntu does since 23.10.
Notesnook's own AppImage then runs without the sandbox and doesn't say so. This one asks.

To allow the sandbox on Ubuntu, give the AppImage an AppArmor profile, with the path you keep it at:

```sh
sudo tee /etc/apparmor.d/notesnook-da >/dev/null <<'PROFILE'
abi <abi/4.0>,
include <tunables/global>

profile notesnook-da /home/*/Applications/Notesnook-DA-*.AppImage flags=(unconfined) {
  userns,
}
PROFILE
sudo apparmor_parser -r /etc/apparmor.d/notesnook-da
```

This lets the AppImage make user namespaces, as Ubuntu's own profiles do for Chrome and VS Code. It
restricts and allows nothing else. Then start Notesnook again.

If you chose to start without the sandbox, that is remembered in
`~/.config/Notesnook DA/run-without-sandbox`. Delete the file to be asked again.

## Making a release

1. `release.env` has the release number for this version of Notesnook. Raise it for every build that
   is given to anyone, or set it back to 1 after moving to a new version of Notesnook.
2. Commit, then `packaging/build-appimage.sh check`.
3. Build the same commit on at least one other machine and compare the hashes: some differences
   only show between machines.
4. Tag it, and publish the `.AppImage`, `.sha256` and `.zsync` from `dist/` as a GitHub release.
   The `.zsync` lets AppImageUpdate, Gear Lever and AppImageLauncher fetch only what changed. The
   app itself never looks for updates. Those tools ask GitHub for the latest release, which is never
   one marked as a pre-release: say that it is a beta in its title instead.

After moving to a new version of Notesnook, `pins.sh` needs its Electron version if the lockfile's
changed. The build says so.
