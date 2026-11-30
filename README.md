<div align="center">

# rewind

### Watch any file in your git history write itself.

Pick a file. rewind replays every commit that shaped it, as if someone were typing it live:<br>
lines appear, deleted code flashes red, each commit message plays like a subtitle.<br>
**Then export it as a GIF** for your README, your pull request or your next talk.

```bash
npx github:ALevesqueDev/rewind
```

[![CI](https://github.com/ALevesqueDev/rewind/actions/workflows/ci.yml/badge.svg)](https://github.com/ALevesqueDev/rewind/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-2dd4bf?labelColor=0c0f16)](LICENSE)
![Dependencies: 0](https://img.shields.io/badge/dependencies-0-fbbf24?labelColor=0c0f16)
![Local only](https://img.shields.io/badge/code-stays%20local-f43f5e?labelColor=0c0f16)

<img src="docs/rewind.gif" alt="A shopping-cart module written over seven commits: quantities, sales tax, discount codes, a bug fix and a refactor to cents, typed live with each commit message as a subtitle" width="100%">

<sub>This GIF was made by rewind itself, from <code>rewind --demo</code>.</sub>

</div>

## Why

`git log -p` tells you *what* changed. rewind shows you *how the code grew*:

- **Understand a file fast.** Watch a 2-year-old module being built step by step, in two minutes.
- **Show your work.** A GIF of your feature coming to life says more than a screenshot in a README, a portfolio or a pull request.
- **Teach.** Replay a refactor in class or in a talk, at the speed you want, and pause on the interesting commit.

## Quick start

You need [Node.js](https://nodejs.org/) **20.12 or newer** and [git](https://git-scm.com/). Run it inside any git repository:

```bash
cd my-project
npx github:ALevesqueDev/rewind              # pick a file in the browser
npx github:ALevesqueDev/rewind src/app.js   # or start on a file directly
npx github:ALevesqueDev/rewind --first      # or on the very first file of the project
```

Expected output:

```
  rewind 1.1.2
  Replaying /home/you/my-project
  Open http://localhost:4747  (Ctrl+C to stop)
```

Your browser opens the player. The file picker lists your **most rewritten files first**: the more commits, the better the film.

**No repository at hand?** `npx github:ALevesqueDev/rewind --demo` replays a made-up shopping-cart module.

<img src="docs/player.jpg" alt="The player: the code being rewritten, the commit as a subtitle, playback controls and the list of commits" width="100%">

### Controls

| Key | Action |
| --- | --- |
| `Space` or click | Play / pause |
| `←` `→` | Previous / next commit |
| `Home` | Back to the first commit |
| `F` | Pick another file |
| `E` | Export a GIF |

Speeds: ½×, 1×, 2× and 4×. Click any commit in the list to jump to it.

### Export a GIF

Click **Export GIF**, choose the first and last commit, the speed and the size (800 × 450 or 1200 × 675), then **Create the GIF**. It is encoded in your browser in a few seconds and is usually 1 to 8 MB. On a long history, the range starts at about a minute (up to the first release when there is one), so the first GIF stays light: pick any other range you like.

### Options

| Option | What it does |
| --- | --- |
| `--repo <folder>` | Replay another repository (default: the current folder). Run from elsewhere, give the file from that repository's root: `rewind src/app.js --repo ../shop` |
| `--port <n>` | Player port (default 4747; the next free one is used if busy) |
| `--no-open` | Don't open the browser |
| `--first` | Start on the very first file of the repository, even if it was deleted since (code first, never a lock file) |
| `--json` | Print the file's replay data (commits and changes) as JSON |
| `--demo` | Replay a made-up repository |

### Rewind to where it all began

Every project starts with a first commit. `rewind --first` opens the file it created, and lets you watch the project grow from its very first line. Among the files born first, code comes before text (a README) and lock files, minified files and images are skipped; then the one with the longest history plays. On a file with more than 1,000 commits, `--first` keeps the *first* 1,000: the film starts on day one.

In the file picker, **Oldest first** lists the files in the order they were created, with a `first commit` badge on the ones that started it all. Old projects rename and delete a lot: **Include deleted files** brings back the files that are gone, and their replay ends on the commit that deleted them.

**Releases are milestones.** Each git tag (`v1.0.0`) shows as an amber badge on the version of the file that was current when it was tagged: in the commit list, in the caption, and as a mark on the progress bar. To make a GIF of "everything up to the first release", pick the commit marked `[v1.0.0]` as the last one in the export.

## How it works

1. **History.** `git log --follow` lists the commits that changed the file, renames included. `git cat-file --batch` reads every version of the file through a single git process.
2. **Changes.** Between two versions, rewind skips the lines they share at the top and bottom, then finds the *longest common subsequence* of the rest, the same idea as `git diff`. The result is a list of hunks: "at line 12, remove these 3 lines, type these 5".
3. **Animation.** The replay is a pure function of time, like a video editor timeline: given *second 14.2*, rewind computes exactly what is on screen. That is why seeking is instant and the export is frame-perfect. Big commits type faster, so a 3,000-line first commit still lasts a few seconds.
4. **Milestones.** `git for-each-ref` reads the tags (an annotated tag is "peeled" to its commit), then one walk over `git rev-list --topo-order` puts each tag on the file's latest commit at that point.
5. **Camera.** Like a game camera, it only moves when the cursor leaves the middle of the screen, and it cuts instead of sliding when the next change is far away.
6. **GIF.** A small encoder written for rewind: a 255-color palette picked from the frames, only the pixels that changed are stored in each frame, and identical frames are merged.

## Privacy and security

- **Your code never leaves your computer.** The player is served from `127.0.0.1`, with no account, analytics or network request beyond your machine. GIFs are encoded in your browser.
- **Read-only.** rewind only reads your repository; it never runs a command that changes it.
- **No command injection.** git is started with an argument list, never through a shell, and only files listed by `git ls-files` can be replayed.
- **Protected from other websites.** The local server rejects foreign `Host` headers (DNS rebinding), accepts only `GET` requests, and sends a strict Content Security Policy.

## Development

```bash
git clone https://github.com/ALevesqueDev/rewind.git
cd rewind
npm start -- --demo
npm test
```

Expected `npm test` output (end of the report):

```
ℹ tests 24
ℹ suites 0
ℹ pass 24
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
```

The tests check the diff against 500 random cases, replay real temporary git repositories (with a rename), decode every exported GIF back pixel by pixel with an independent decoder, and probe the server's security checks.

There is **no `.env` file** and nothing to configure. If you ever add one, never commit it (it is in `.gitignore`).

### Project structure

```
rewind/
├── bin/rewind.js       # The command: options, demo, opening the browser
├── src/
│   ├── git.js          # git log --follow, git cat-file --batch, tracked files
│   ├── diff.js         # Line diff (longest common subsequence) into hunks
│   ├── server.js       # Local server (127.0.0.1) with security checks
│   └── demo.js         # The made-up repository behind --demo
├── public/
│   ├── timeline.js     # The replay as a pure function of time
│   ├── render.js       # Canvas drawing and the camera
│   ├── highlight.js    # Language-agnostic syntax highlighting
│   ├── gif.js          # GIF encoder (palette, frame differences, LZW)
│   └── app.js          # The player page
└── tests/              # node:test suites
```

## Troubleshooting

| Problem | Cause and fix |
| --- | --- |
| "is not inside a git repository" | Run rewind inside a repository, or pass `--repo /path/to/repo` |
| A file is missing from the picker | Only committed files are listed: commit it first. A deleted file appears with **Include deleted files** |
| "This is a binary file" | rewind replays text files only (images, archives and fonts are skipped) |
| `SyntaxError` or `parseArgs` errors at start | Node.js is older than 20.12. Install a current version |
| The browser does not open | Open the address printed in the terminal |
| The GIF is too heavy | Export fewer commits, a faster speed or the 800 × 450 size |

## Limits

- Syntax highlighting is approximate and works line by line (a multi-line string may be colored as code).
- Files over 1 MB are skipped. Histories over 1,000 commits are shortened: older commits become the starting state (with `--first`, the later commits are left out instead). The commit list says which part is shown.
- rewind reads the current branch (`HEAD`). Repositories with several first commits (merged histories) are supported: `--first` picks the oldest.
- In a **shallow clone** (`git clone --depth`, the default in most CI) the oldest commits are not on your machine: rewind says so, and `git fetch --unshallow` brings them back.
- In a **partial clone** (`--filter=blob:none`), git downloads the old versions of a file from *your own* git server the first time you replay it, so the first replay can take a few seconds.
- Merge commits are followed the way `git log --follow` follows them.
- git recognises a rename only when the moved file is at least 50% the same. A file moved *and* rewritten in one commit starts a new history (tip: move in one commit, change in the next).

## More tools

Free and open source, like this one.

| Tool | What it does |
| --- | --- |
| [**hotspots**](https://github.com/ALevesqueDev/hotspots) | Find where the bugs of tomorrow live: a heat map of your code from its git history |
| [**codemetro**](https://github.com/ALevesqueDev/codemetro) | Your codebase as a metro map, interactive or as an SVG poster |
| [**codegraveyard**](https://github.com/ALevesqueDev/codegraveyard) | Find the dead code in your JS/TS project and visit it in a graveyard |
| [**Repopolis**](https://github.com/ALevesqueDev/repopolis) | Fly through any GitHub repository as a 3D city at night |
| [**Unlocate**](https://github.com/ALevesqueDev/unlocate) | See what your photos reveal (GPS location, date, device), then remove it |

## License

[MIT](LICENSE) © André Levesque

If rewind brought one of your files to life, a ⭐ helps other people find it.
