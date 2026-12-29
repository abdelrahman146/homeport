# Architecture

One Node.js process, started by macOS at login. It runs nginx as its child, answers the dashboard, and watches `config.yaml`.

| Part | File |
| --- | --- |
| Config: reading, checking, changing single values | `src/server/config.ts` |
| nginx: writing its config, running and restarting it | `src/server/nginx.ts` |
| Apps: whether they answer, starting and stopping | `src/server/apps.ts` |
| Who may do what: names, sign-in | `src/server/access.ts` |
| Files and notes: what both do on the disk | `src/server/disk.ts` |
| Files: looking around, changing, downloading, uploading | `src/server/files.ts` |
| Files: searching by name, in a process of its own | `src/server/search.ts`, `src/server/search-host.ts` |
| Files: the favourites, kept in `favourites.json` | `src/server/favourites.ts` |
| Files: their window, and what is being uploaded | `src/web/Files.tsx`, `src/web/uploads.ts` |
| Files: making small and viewable copies of pictures | `src/server/previews.ts` |
| Files: showing one large, and the fingers on it | `src/web/Preview.tsx`, `src/web/Pdf.tsx`, `src/web/zoom.ts` |
| Notes: reading, saving, searching, and links that follow | `src/server/notes.ts` |
| Notes: what a link and a title are, for both sides | `src/shared/notes.ts` |
| Notes: their window, the editor, and saving by itself | `src/web/Notes.tsx`, `src/web/editor.ts`, `src/web/keeper.ts` |
| Notes and code: reading and saving a text without losing another | `src/server/text.ts` |
| Code: projects, searching, saving | `src/server/code.ts`, `src/server/git.ts` |
| Code: the languages, and the first files of each | `src/shared/languages.ts`, `src/server/starters.ts` |
| Code: mistakes, suggestions and definitions, on the server | `src/server/help.ts`, `src/server/lsp.ts` |
| Code: the programs that understand languages, and installing them | `src/server/helpers.ts` |
| Code: the same in the editor | `src/web/assist.ts`, `src/web/Assist.tsx` |
| Code: its window | `src/web/Code.tsx` |
| Code: the open files, old and new lines, what is run | `src/web/bench.ts`, `src/web/diff.ts`, `src/web/runner.ts` |
| What the editors share, and what the terminals share | `src/web/writing.ts`, `src/web/screen.ts` |
| Terminal: who may in, and the process that holds the shells | `src/server/terminal.ts`, `src/server/terminal-host.ts` |
| Terminal: its window | `src/web/Terminal.tsx` |
| Computer: what macOS says about it | `src/server/readings.ts` |
| Computer: programs, whose a process is, ports, quitting | `src/server/programs.ts` |
| Computer: the past, the sentence, staying awake, its API | `src/server/computer.ts` |
| Computer: its window | `src/web/Computer.tsx` |
| Docker: finding it, speaking to it, starting and stopping it | `src/server/engine.ts` |
| Docker: logs, cleaning up, its API | `src/server/docker.ts` |
| Docker: the containers and what is done to them | `src/server/containers.ts` |
| Docker: files inside containers and volumes | `src/server/inside.ts`, `src/server/tar.ts` |
| Docker: how a container was made | `src/server/facts.ts` |
| Docker: usage over time, and noticing what stopped | `src/server/watch.ts` |
| Docker: images, volumes, downloads, new containers | `src/server/stock.ts` |
| Docker: its window | `src/web/Docker.tsx`, `src/web/Stock.tsx`, `src/web/Inside.tsx` |
| Widgets: what each of them shows, and asking the apps | `src/server/widgets.ts`, `src/shared/widgets.ts` |
| Widgets: drawing them, choosing them, and which are there | `src/web/Widgets.tsx`, `src/web/Choices.tsx`, `src/web/arrangement.ts` |
| Widgets: which place each of them gets | `src/web/grid.ts` |
| Notifications: what is told, to whom, and when | `src/server/news.ts`, `src/shared/news.ts` |
| Notifications: sealing them for a closed browser | `src/server/push.ts`, `src/web/public/sw.js` |
| Notifications: the notice, the list, who may tell | `src/web/News.tsx` |
| What windows share: place, size, moving them | `src/web/window.ts` |
| Dashboard and its API | `src/server/app.ts`, `src/web` |
| Icons and the picture for links, drawn from the logo | `src/server/logo.ts`, `src/server/draw.ts`, `assets` |
| The desktop: where everything is, gestures, motion | `src/web/desktop.ts`, `src/web/motion.ts` |
| What is on it: dock, control centre, all apps, sign-in | `src/web/main.tsx` |
| What is in the dock, and what is hidden | `src/web/dock.ts` |
| Glass and backgrounds, drawn with WebGL | `src/web/glass.ts`, `src/web/wallpapers.ts` |
| The light through the day | `src/web/scene.ts` |
| Settings of the look, kept in the browser of each device | `src/web/settings.ts`, `src/web/Settings.tsx` |
| Tailscale | `src/server/tailscale.ts` |
| Starting at login | `src/cli/macos.ts` |
| Commands | `src/cli` |

## Requests

* nginx listens on `127.0.0.1:<port>` and the dashboard on the port after it. Nothing listens on the network; Tailscale brings requests in.
* Only known names are answered (`localhost`, those from Tailscale, `hosts` in the config), for every app. This stops websites that point their own name at `127.0.0.1` (DNS rebinding).
* `/apps/<id>/` goes to the port of the app, without that path and with `X-Forwarded-Prefix`. Uploads and answers are not buffered, and WebSockets pass.
* When nothing listens there, nginx asks the dashboard for a page instead. Errors an app sends itself pass unchanged.

## Config

* A change is checked by Homeport, then by `nginx -t`, and only then used. The last good file is kept in `run/last-good.yaml` for a restart in between.
* A mistake in `nginx/extra` turns only those rules off.
* A new `port` needs a restart, because Tailscale and the browser point at the old one.
* The names from Tailscale are kept in `run/names.json`: at login Homeport can be up first.

## Apps

* An app runs if its `health` address answers with anything below 500. Nothing else is assumed about it.
* `start` may stay in the foreground or go to the background. It gets a process group of its own, so apps outlive Homeport.
* Without `stop`, that group is ended. It is recognised by number and starting time, since numbers are used again.
* Apps always get the same few environment variables, whoever starts them. `PATH` is the one of the terminal that last ran `homeport start`.

## The admin

* The password is stored as a scrypt hash. The session is a signed cookie for 30 days, limited to `/api`, so it is not sent to the apps. A new password ends every session.
* The browser sends only the id of an app. Commands come from the config alone.
* After four wrong passwords each try has to wait, up to a minute.

## Files

* Everything is under `/api/files`, for the admin only. Paths are whole ones, and what the user of the computer may do is the only limit.
* An upload is the plain body of a request. It is written to a hidden `.homeport-….part` file beside its place, and gets a free name only when all of it has arrived. So nothing is replaced, and an interrupted upload leaves nothing.
* Large photos, and kinds that browsers do not know, are looked at as copies: `/api/files/picture` makes a WebP in one of three sizes. `sharp` reads the usual kinds, `sips` of macOS the others and the first page of a PDF, `qlmanage` takes a still from a video. The page asks for the original of small and moving pictures, to zoom in, and for videos, music and PDFs. Drawings (SVG) only ever arrive as pictures.
* These copies are in `run/previews`, under a name made of the path, size and time of the file, so a changed file gets a new one. The oldest go when there are more than 500 MB, and all that nobody looked at for 30 days. The files themselves are only read.
* Broken files can keep the tools of macOS busy for ever. Each has a time limit, few run at once, and videos wait in a line of their own.
* PDFs are drawn by `pdf.js` onto a canvas, so nothing inside them can run or reach the page.
* A download is always an attachment, with a policy that keeps it from running. A page among the files must never act in the name of the admin, and views of files have to respect that too.
* Folders are packed while they are sent. What could not be read is listed in `Not included.txt`.
* The Trash is that of macOS, asked through `osascript`. Nothing is deleted for good.
* Reading a protected folder waits until the person at the Mac has answered macOS. So items in the home folder are not counted, and the same folder is only read once at a time.
* A search walks through the folders and keeps all names in memory, so the next letter is answered at once. Names older than 20 seconds are read again behind the answer, and after a minute without a search the process ends. The page asks again until everything was looked through.
* That is a process of its own because each folder macOS asks about holds a thread. A few of them would stop all reading in Homeport.
* Every folder is a step in the history of the browser, with its path in the state and not in the address.

## Notes

* Everything is under `/api/notes`, for the admin only. The files in `Documents/Notes` are all there is: no database, and nothing beside them. The folder is made with the first note.
* Each text has a version, made of its content. Saving names the version it was made from. If the file has another one by then, nothing is written and the answer is 409 with the text that is there.
* The page keeps what is not saved yet in the storage of the browser, until the server has it. It asks every three seconds whether the open note was changed by others.
* Renaming and moving goes through all notes, and corrects the links and the addresses of pictures.
* The editor is CodeMirror. The text in it is always the Markdown itself, and everything that looks different is a decoration. So a note is saved as it was written, to the last space.
* Paths outside `Documents/Notes` are only answered when the files are turned on too.

## Code

* Everything is under `/api/code`, for the admin only. Paths are whole ones, as with the files.
* The page asks every three seconds for all it shows in one request, `look`: the unfolded folders, what changed, and the open files with the version it has of each. Only texts with another version are sent.
* What changed comes from `git`, which is only asked and never writes, except for the first commit of a new project. Without git, or outside a repository, that part is not shown.
* Programs run in the shell of the user, so that they find the same tools as in the terminal. A second process of `terminal-host.ts` holds them, behind a socket file of its own, so they outlive a restart of Homeport and never mix with the terminals.
* The same task in the same folder is only there once: running it again ends the one before.
* The page keeps one editor and gives it the state of the file that is shown, so each file has its own cursor and undo. What is not saved is kept in the storage of the browser as well.
* Mistakes, suggestions and definitions come from the language server of each language, the same that other editors use. One runs for each open project, three at most, and it ends after ten minutes without a question.
* The page sends the text with each question, and after the first time only what changed. The helper sees the unsaved texts of the page that asks, and every other file as it is on the disk. When the server does not know a text, it answers 409 and gets the whole one.
* Single scripts have no project around them. For TypeScript the helper is shown a `tsconfig.json` that is not on the disk. Go scripts that share a folder are each shown to it in a folder of their own. Nothing is written beside the scripts.
* A helper is only installed when somebody presses the button. A project's own copy of TypeScript is never started, because looking at a file must not run what is in a project.
* Another helper is one entry in `src/server/helpers.ts`, and its name with the languages it knows.
* A new language is one entry in `src/shared/languages.ts`. With a first script for it in `starters.ts`, it can be chosen for new scripts.

## The terminal

* The page opens one WebSocket, `/api/terminal`. `terminal.ts` checks it and passes it on, unread, to `terminal-host.ts`, a process of its own behind a socket file only the user can open. So shells outlive a restart or an update of Homeport. It ends by itself when there are no shells and no pages, or when the terminal is turned off.
* Let in is a page of this address (the `Origin` has to be there and match) whose cookie is that of the admin. A new password shuts out open pages at once.
* The host keeps the screen of every shell. A page that arrives gets it as it is now, then what follows. A page that falls behind is skipped, and gets the screen again once it has caught up.
* All devices see the same shells. The one used last decides the size.
* The host answers programs that ask about the terminal, and the pages keep silent, so that there is one answer.
* `src/shared/terminal.ts` is what both sides say. When it changes, raise the number in the name of the socket file. The first terminal after that ends the older process.

## Computer

* Everything is read with programs that come with macOS, and none of them needs a permission. `readings.ts` and `programs.ts` have one function for each that understands its words, and these are tested with texts.
* Every 15 seconds one look is added to the history: minutes, kept for a day in memory, and written to `run/past.json` every ten minutes and at the end. While the computer sleeps nothing is measured, and the line has a hole there. When `computer` is off, nothing is measured at all.
* The page asks every three seconds while somebody looks. Answers are kept for a moment, so several pages cost no more than one.
* Whose a process is: first what Homeport knows (its own apps, the terminals, itself), then the app that macOS holds responsible, then the project it was started in, then its own name. The question about the responsible app has no public function. When it is gone one day, the folder of the program answers instead.
* The page names an app to quit by its place, and the server looks again whether it may be: only apps that macOS counts as open, never those of macOS itself, and never Tailscale. Nothing is ever forced to quit.
* A listening program is ended by its number and the time it began, because numbers are used again. It gets five seconds to end by itself.
* Staying awake is `caffeinate -s`, which only counts while there is power, and ends with Homeport.
* Tests only look at the real computer. They never send a request to quit an app that exists, and only end a server they started.

## Docker

* `engine.ts` speaks to the socket of Docker itself, without a library. It looks for the socket the way the `docker` command does: the environment of the user, the chosen context, then the usual places. Docker on another computer is not used.
* Starting and stopping Docker is `docker desktop start` and `stop`, so it only works with Docker Desktop.
* The program behind Docker Desktop can end while its window stays. `docker desktop start` then says that all is well and starts nothing, so starting closes such a window first. `docker desktop status` takes about 16 seconds then, and nobody waits for it.
* Docker answers `null` for many empty lists. Read them with `?? []`.
* Cleaning up never uses the prune commands of Docker, except for the build cache. It deletes one thing at a time, and only what the page showed and what still nothing uses, so nothing disappears that was not on the list. Nothing is ever deleted by force.
* `stock.ts` holds images, volumes, downloads and new containers. A download goes on when the page is closed, and ends when Homeport ends. Docker only says how big a part of an image is when it begins with that part, so the total is not known at first.
* A new container is only made with ports on `127.0.0.1`, unless somebody wants more. Each folder in which an image keeps something gets a volume with a name, because Docker would make one without. When it cannot start, the container and the volumes that were made for it are taken away again, and never one that was there before.
* The settings of a container often hold passwords. They are never written to the log.
* The size of a volume takes long to measure. It is known from the last time that Clean up counted.
* The terminal inside a container is a third process of `terminal-host.ts`. The page can only name a container. The command is always the same.
* Files in a running container are listed with a small fixed script inside it. The path is handed over as an argument, never as code. A container that is off, or has no shell, is read through the archive that Docker makes of a folder, which can take a while for a big one, so what was found is kept for a minute.
* A volume is read through a container that uses it. When there is none, one is made with the volume read-only, never started, and deleted right after. It carries the label `homeport.helper` and is never listed. One that was left behind is deleted the next time.
* Values of settings that look secret are not sent to the page before somebody asks for that one. `isSecret` in `src/shared/docker.ts` decides, and rather hides too much.
* `watch.ts` looks every 15 seconds, and more rarely while nothing runs. The past is kept by the name of a container, so it goes on when a new one takes its place. A container that somebody stopped, here or elsewhere, is told from one that failed by asking Docker whether it was sent a signal. When Docker itself ends, nothing is told.
* Tests use a pretend Docker, `test/fake-docker.ts`, with a pretend `docker` command. `HOMEPORT_DOCKER` names the command to use. Tests must always set it, so that they never reach a real Docker.

## Widgets

* A widget is named by what it shows: `computer`, `docker`, `note:<path>`, `folder:<path>` or `app:<id>`. Each browser keeps the names and their order. The places follow from the order and the size of the screen, so there is nothing else to keep.
* The page asks for all of them in one request, `/api/widgets/look`, every four seconds while the desktop can be seen. One that has not answered after three seconds does not keep the others waiting. Answers are kept for a moment, so several pages cost no more than one.
* A widget shows no more than its window does: without `notes: true` there are no notes, and without `files: true` only those in `Documents/Notes`.
* Homeport itself asks an app, at the port and path in the config, and passes on only the fields it knows, as text. So an app cannot put code or its own look on the desktop.
* Ticking something off changes that one line. It is found by its words when others stand above it now, and saved the way the notes are, so nothing that was written meanwhile is lost.
* `Desktop` moves them: React says which are there, and `grid.ts` where they belong. They are panels of the same glass as the dock, so they melt together when they come close. Whatever opens over them makes them step back.
* A new kind needs an entry in `src/shared/widgets.ts`, an answer in `src/server/widgets.ts`, and how it looks in `src/web/Widgets.tsx`.

## Notifications

* Everything goes through `tell` in `news.ts`. It looks at the rules, keeps the last 40 in `news.json`, and sends them on. The open dashboard hears of them because `/api/view` names the number of the newest one, and then asks for the list.
* Homeport looks at the apps every 20 seconds, and at the computer every minute. `Worry` and `Absent` decide what is worth a message: once, not again while it lasts, and not for what is over in a moment.
* `POST /api/tell` is for programs on this computer. It is only answered on the port of the dashboard itself, never through nginx, and never for a website, whose browser always names an `Origin`.
* A closed browser is reached with Web Push. `push.ts` seals each message for one browser (RFC 8291) and signs who sends it (RFC 8292), with keys made on this computer. It only sends to the services of the known browsers, so a made-up address cannot send Homeport anywhere else.
* The messages have the form of Declarative Web Push. Safari shows them by itself, and other browsers through the service worker.
* A device that has the dashboard open gets nothing on top. A device is forgotten when its browser says so, when somebody signs out on it, and with a new admin password.
* `Desktop` draws the notice: a drop falls out of the button and grows as wide as its words. Over a window, where that glass cannot be seen, it has the glass of the browser.
* Tests never talk to a real service.

## Room for more

Several computers and public sharing are planned, and neither of them is built. What they can rest on: `/api/view` describes everything the dashboard shows, Tailscale is one file with "send the address here" and "take it back", and the system-specific part is one file as well.

## The logo

`assets/logo.svg` is Homeport's own, and `logo:` in the config takes its place. `draw.ts` turns either into every icon and `share.jpg`, in a process of its own, into `run/logo/<version>`. The version is made of the file, its date and the name; it stands in every address, so browsers get a new logo at once. A logo that cannot be used is reported like a mistake in the config, and Homeport's own stays.

`assets/evening.jpg` is the background "Dunes" at 19:20. `assets/fonts` is Urbanist as TrueType, which the drawing of text needs; both come from the packages the dashboard uses.

## The look

React says what is there, and `Desktop` moves it: one loop per screen refresh places the dock, the panels and the clock, and hands the glass panes to `Glass`, which draws them with the background on one canvas. Without WebGL the panes are plain elements with the blur of the browser.

* **A new background** is one entry in `WALLPAPERS`: a name, a GLSL function `scene(u, soft)` and its colours at noon and at night. Sunrise and sunset are shared. A test checks that white text stays readable on its sky.
* **A new font** is a `@fontsource-variable` package, its import in `main.tsx` and an entry in `FONTS`. A browser only loads the fonts it shows.
* All apps share the address and so the storage of the browser. The settings are saved under `homeport settings`.
