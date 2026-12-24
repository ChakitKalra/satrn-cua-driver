# satrn-cua-driver

A small mirror of the [Cua Driver](https://github.com/trycua/cua) Rust crates
that SATRN's Computer Use is built on. The full upstream repository is about
1.5 GB to fetch through Cargo; this is only the part SATRN needs.

Not an official Cua project. The code is Cua AI's, under the MIT licence
([LICENSE](LICENSE), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).
[UPSTREAM](UPSTREAM) names the exact release and commit it came from.

Don't edit the mirrored files: the next update replaces them. The only change
from upstream is the `members` list in `Cargo.toml` (and `Cargo.lock`, which
Cargo trims to match). Files under `crates/`, `Skills/` and `include/` are
byte-for-byte copies. Upstream's docs and Linux helper aren't included, so
some of upstream's own tests won't run here.

## Updating

Needs git, Node 22+ and Rust.

```
node update.mjs v0.85.1 --dry-run   # try it, change nothing
node update.mjs v0.85.1             # update, commit and tag
git push origin main v0.85.1
```

The script stops, leaving this repo as it was, if a crate or file isn't MIT,
a crate starts depending on one that isn't on the approved list, a copied file
differs from upstream, or the crates don't build. The build check covers only
the system you run it on, so run it on both Windows and macOS.

On Windows the build needs Visual Studio's Spectre-mitigated libraries (so does
SATRN's). If it fails with "No spectre-mitigated libs were found", open Visual
Studio Installer › Modify › Individual components and add "MSVC v143 - VS 2022
C++ x64/x86 Spectre-mitigated libs (Latest)". `--skip-build` leaves the build
check out; build that version another way before using it.

## Using a new version in SATRN

1. On a branch, set `git` and `rev` on the three Cua lines in
   `crates/satrn-platform/Cargo.toml` to this repo and the new commit.
2. Run `cargo check -p satrn-platform`, and check that `Cargo.lock` changed
   only for the Cua crates and anything their new version needs.
3. Run `cargo test -p satrn-platform cua`, then try Computer Use on Windows
   and macOS.

To go back, restore the old `rev` and `Cargo.lock`. Never move or delete a tag
here: older SATRN commits build from them.
