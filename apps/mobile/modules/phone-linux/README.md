# phone-linux

Jarvis's own Linux on the device, from the same image on both systems. The TypeScript face is
`src/phone-linux`; where Linux cannot run it reports `unsupported` and the app works as before.

- **Android** (arm64, Android 10 or later): proot, an installed image, and one foreground service
  that runs one program. The sections up to "Licences and source" are about it.
- **iPhone and iPad** (iOS 18 or later, more than 3.5 GB of memory): a small virtual computer
  inside the app. See [the last section](#iphone-and-ipad).

## Folders

Under the app's `noBackupFilesDir/linux` (never in a cloud backup):

| | |
|---|---|
| `sys-<time>` | the image. **Replaced by every update.** `current` names the live one |
| `home` | the guest's `/root`: projects, sign-ins, Jarvis's data. Survives updates |
| `data` | the guest's `/var/lib/jarvis`: databases and other service data. Survives updates |
| `logs` | `program.log` (and `.1`), 1 MB each |

The image must be a gzip tar (ustar, PAX or GNU) of a root filesystem. It is unpacked by `Tar.kt`,
not the phone's `tar`, which silently cuts symbolic link targets at 100 characters. Hard links become
copies, device files are skipped, and a path through a symbolic link is refused. Anything a user must keep has to be under `/root` or `/var/lib/jarvis`.

## Packs

`installPack` lays a pack over the live `sys-<time>` folder with `Tar.kt` (each file written beside
and renamed in) and then runs the command it is given (`jarvis-phone packs`). Linux must be stopped.
A marker under `var/lib/jarvis-phone/partial` stands until the last step, so a pack cut short reads
as broken and adding it again repairs it. A new image has no packs.

## Limits

- Android 12 and later may kill child processes beyond a phone-wide limit of 32 ("phantom process
  killer"). Several services at once have not been measured against it.
- The guest does not use Android's Private DNS (see `Device.writeResolvConf`).
- proot runs without `--sysvipc`; only one Postgres may use a data folder.

## Tests

The decisions are in `Logic.kt` and the unpacking in `Tar.kt`. After `expo prebuild`, from `apps/mobile/android`:

```sh
./gradlew :phone-linux:testReleaseUnitTest
```

## Bundled binaries

`android/src/main/jniLibs/arm64-v8a`, taken unmodified from the Termux aarch64 packages
(`https://packages.termux.dev/apt/termux-main/pool/main/`). Android only unpacks files named
`lib*.so`, so three are renamed; `libtalloc.so` is linked back to `libtalloc.so.2` at run time.

| File | From | SHA-256 |
|---|---|---|
| `libproot.so` | proot 5.1.107.105, `bin/proot` | `cc40ca2e090178eee6a5a2fa59105cf394e8c83230315abc8aa2aacc56136826` |
| `libloader.so` | proot 5.1.107.105, `libexec/proot/loader` | `1da54355333cca3fb6ee10e3b82a24df24fb230c99241ce83809bf9e240609b5` |
| `libtalloc.so` | libtalloc 2.6.0, `lib/libtalloc.so.2.6.0` | `71983028b0c38e5e3efe635a3c249724d6af73dfee7c40731430b397599e6cb5` |
| `libandroid-shmem.so` | libandroid-shmem 0.7 | `84475798e07c8174dbbfaec70a827fdb02f19ffa69a589380c13e7507fd0e731` |

Packages the files came from:

| Package | SHA-256 of the `.deb` |
|---|---|
| `proot_5.1.107.105_aarch64.deb` | `da329490a50b9708d3be17357013cb3cd1c20b84c1849b51d437cb19ea2b1439` |
| `libtalloc_2.6.0_aarch64.deb` | `9e1a28ccd53d96cf3f45ee51275f006f642cada4ee551dc38a1a96d4978d753d` |
| `libandroid-shmem_0.7_aarch64.deb` | `0da3a24d558b93c92bcf8d611e0826a99ff96e396b148e6cdf33b47c47c57ff6` |

## Licences and source

| Library | Licence | Source (SHA-256 as the Termux build script states it) |
|---|---|---|
| proot and its loader | GPL-2.0-or-later | `https://github.com/termux/proot/archive/v5.1.107.105.zip` (`d41ccba799f2998b19f13b89cf1bcc756cdd1f264f8d74f41fbf6bcf77990971`) |
| talloc | LGPL-3.0-or-later (the Termux package is labelled GPL-3.0) | `https://www.samba.org/ftp/talloc/talloc-2.6.0.tar.gz` (`26e4cfaaf37ef924b453079fcc08ef5deb612caf6579b11fe29ebedd6f60d93d`) |
| libandroid-shmem | BSD 3-Clause, copyright 2013 Sergii Pylypenko, 2017 Fredrik Fornwall | `https://github.com/termux/libandroid-shmem/archive/refs/tags/v0.7.tar.gz` (`1e5ff8459bc0a8c229dd8a94b27d119987e09ef3414331c2b5ebfff20b98e867`) |

Build scripts: `https://github.com/termux/termux-packages` under `packages/proot`,
`packages/libtalloc` and `packages/libandroid-shmem`.

proot runs as a separate program and is not linked into Jarvis. **Before an APK that contains
these files is released**, the release must carry the licence texts (GPL-2.0, GPL-3.0, LGPL-3.0,
the BSD notice above) and a copy of the source archives, so the offer of source does not depend on
someone else's server.

## iPhone and iPad

iOS has no proot, so the app carries a virtual computer with Debian's own kernel and boots the
image in it. It is as fast as the device only when iOS lets the app write code while it runs. iOS
allows that to an app with a debugger, once per launch: the Mac that signed Jarvis attaches for a
moment, answers `brk #0x69` (`ios/Engine/CodeRegion.c`, `packages/desktop/src/apple-device/wake.ts`)
and leaves. `isAwake()` says whether that has happened and `wake(ms)` waits for it. Without it
nothing starts, and every call that needs Linux fails with `ERR_PHONE_LINUX_ASLEEP`.

`node scripts/ios-linux.mjs` makes the parts, before `expo prebuild`. They are not in git; an app
built without them reports `unsupported`.

| Part | What it is |
|---|---|
| `ios/Frameworks/Crate.xcframework` | the virtual computer, built from its source at a fixed commit with `ios/patches` |
| `ios/Frameworks/slirp.xcframework`, `glib.xcframework` | its network, checked by SHA-256 |
| `ios/Kit` | the kernel and the first programs, from `packages/phone-image/vm` |

`packages/phone-image/vm/init` mounts the disks, lays an image or a pack down, and hands over to
`agent.mjs`, which does what the app asks for over a console.

Under the app's `Application Support/linux` (never in a backup):

| | |
|---|---|
| `system.img` | the image. **Replaced by every update** |
| `user.img` | `/root` and `/var/lib/jarvis`. Survives updates |
| `memory.img` | the memory of Linux, 2 GB reserved. Awake or asleep, it is this file |
| `saved.img` | room for when that memory runs short |
| `linux.log` | what Linux printed last |

- **In the background** iOS gives the app about 30 s, at about a tenth of the speed: too little to
  write a running Linux to the disk. So its memory is a file from the start, and leaving the app only
  puts Linux to sleep. Back in the app it goes on at once; if iOS closed the app, it goes on from
  the file with the same programs running. Restarting the device ends them.
- **Servers in Linux** are reached at `127.0.0.1` on the device. Linux dials out to the app for
  each connection, with a key made for that one, because iOS closes what a sleeping app listens on.
- **Disks do not shrink:** what is deleted in Linux is used again by Linux, not given back to iOS.
- **Newer chips** (A15, M2 and later) need the Mac to go through the code memory page by page.
  That part has not been tried on such a device.

| Library | Licence | Source |
|---|---|---|
| crate | MPL-2.0; the changed files are `ios/patches` and `ios/Engine/CodeRegion.*` | `https://github.com/oneamendez/crate`, commit in `scripts/ios-linux.mjs` |
| libslirp | BSD 3-Clause | `https://gitlab.freedesktop.org/slirp/libslirp` |
| GLib | LGPL-2.1-or-later, as a framework of its own that can be replaced | `https://gitlab.gnome.org/GNOME/glib` |
| Linux, BusyBox, e2fsprogs, GNU tar | GPL-2.0, GPL-2.0, GPL-2.0, GPL-3.0-or-later | Debian's source packages of the versions in `packages/phone-image/vm/Dockerfile` |

They run beside Jarvis's own code and are not part of it, except crate, libslirp and GLib, which the
app links. **Before an app that contains them is released**, the release must carry their licence
texts and a copy of the sources, as for Android.
