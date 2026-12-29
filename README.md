<div align="center">

<img src="docs/images/logo.png" width="104" alt="" />

# Homeport

**A home screen for the apps that run on your Mac, on all your devices.**

[Install](#install) · [Add an app](#add-an-app) · [Make it yours](#make-it-yours) · [Commands](#commands) · [How it is built](docs/ARCHITECTURE.md)

<img src="docs/images/desktop.jpg" alt="The Homeport dashboard at dusk: a large clock over dunes, and a glass dock with five apps" />

</div>

You run things on your computer: a recipe box, a photo library, the tool you built last weekend. Each has its own port, and none of them is on your phone.

Homeport puts them all behind one address. A dashboard shows them, nginx gives each one a path of its own, and [Tailscale](https://tailscale.com) makes that address reachable from your own devices without opening it to the internet.

```
your phone → Tailscale (https) → nginx ─┬─ /              the dashboard
                                        ├─ /apps/recipes/ an app on port 5000
                                        └─ /apps/photos/  an app on port 6000
```

- **One file to configure.** Add an app to `config.yaml` and save. It is there.
- **Start and stop apps from anywhere.** From the dashboard with a password, or from the terminal.
- **Feels like an operating system.** A glass dock, gestures, a control centre, and seven moving backgrounds whose light follows your day.
- **Your files, if you want them.** Find any file by its name, look around in the folders of your Mac, download and upload, from the sofa or from the train.
- **Notes, if you want them.** Write on the laptop, go on writing on the phone. They stay plain Markdown files on your Mac.
- **Code, if you want it.** Read projects, make small fixes, run them and their tests, from the sofa as well. Everything runs on your Mac.
- **A terminal, if you want one.** The command line of your Mac in a window or on your phone, with shells that go on when you close it.
- **How your Mac is doing, if you want it.** One sentence says whether everything is fine. Behind it are memory, storage, battery and what uses them, and you can quit a program from the train.
- **Widgets on the desktop.** A to-do list you can tick off, the newest downloads, how your Mac is doing, and whatever your own apps want to show.
- **Works on a phone.** Add it to the home screen, and it opens like an app.
- **Yours to name.** Your own name, your own logo.
- **No cloud, no account, no tracking.** Homeport listens only on your computer.

> [!NOTE]
> Homeport is young and runs on macOS only. There is no release to download yet, so you install it from the source.

<div align="center">
<img src="docs/images/phone.webp" width="760" alt="Homeport on a phone: the home screen, all apps, and the control centre with a switch for each app" />
</div>

## Install

You need macOS and [Node.js](https://nodejs.org) 22.13 or newer. nginx and Tailscale are needed too; the setup helps you get them.

```bash
git clone https://github.com/abdelrahman146/homeport.git
cd homeport
npm run setup
homeport setup
```

`npm run setup` builds Homeport and installs it into `~/homeport/app`. `homeport setup` then goes through the rest with you: nginx, Tailscale, the name of your dashboard and an admin password. At the end it tells you your address.

From then on Homeport starts when you log in. Your apps do not: you start them yourself.

To update, run `git pull` and `npm run setup` again.

## Add an app

Everything is in `~/homeport/config.yaml`. Changes count as soon as you save.

```yaml
name: Homeport
logo: icons/logo.svg              # optional, see below
port: 4700
tailscale: true
admin:
  username: me
  password: scrypt$...            # written by: homeport password
apps:
  recipes:                        # its address: /apps/recipes/
    name: Notes
    description: What I want to remember
    icon: icons/recipes.svg       # a file in ~/homeport
    port: 5000                    # where it listens on 127.0.0.1
    health: /                     # answers when the app is up
    widget: /widget               # optional, what it shows on the desktop, see below
    start: recipes start          # optional
    stop: recipes stop            # optional; without it, what "start" began is ended
```

Only `name` and `port` are needed for an app. If there is a mistake in the file, Homeport goes on with the last good version and tells you the line, in `homeport status` and to the admin on the dashboard.

`files: true` adds [your files](#files), `notes: true` adds [notes](#notes), `code: true` adds [code](#code), `terminal: true` adds [a terminal](#the-terminal), `computer: true` adds [the computer itself](#computer), and `docker: true` adds [Docker](#docker).

`hosts` lists more names this computer may be reached by. Those from Tailscale are known already. Rules of your own for nginx go into `~/homeport/nginx/extra/*.conf`.

### What an app has to do

An app lives under a path, so it must not assume that it owns the whole address:

- **Links.** `/style.css` belongs to the dashboard. Homeport takes `/apps/recipes` off before it passes a request on, and names it in the header `X-Forwarded-Prefix`. The easiest way is to write it into a `<base href="/apps/notes/">` tag and keep every link relative.
- **Storage.** All apps share one address, and with it the browser's `localStorage`, caches and cookies. Put the name of the app into the names you use there.

### What an app can show on the desktop

With `widget:`, an app can bring a [widget](#widgets) of its own. It only has to answer with a little JSON at that path. Homeport draws it, so it always fits the desktop. Everything in it is optional:

```json
{
  "value": 12,
  "label": "orders today",
  "bars": [{ "name": "M", "value": 7 }, { "name": "T", "value": 12 }],
  "lines": [{ "text": "Lentil soup", "detail": "Tonight" }]
}
```

`value` and `label` are the large number and what it counts. `bars` stand beside it, up to 14, with the last one in colour. `lines` are a list, up to 8, and make the widget twice as high. Homeport asks every few seconds while somebody looks at the desktop, and waits up to 2.5 seconds, so the answer should come from memory. It asks directly at `127.0.0.1`, without the sign-in of the person who looks.

### How an app can tell you something

Send a little JSON from the app to Homeport, on the same computer. Apps that Homeport starts find the address in `HOMEPORT_TELL`:

```js
await fetch(process.env.HOMEPORT_TELL, {
  method: 'POST',
  body: JSON.stringify({ app: 'recipes', title: 'A new recipe', text: 'Lentil soup', to: '/recipes/lentil-soup' }),
});
```

`app` is its name in the config, and `to` the page of the app that opens with a tap. Up to 20 an hour are passed on. For an app that you start yourself, the address is `http://127.0.0.1:8081/api/tell`, with the port after the one of Homeport. In a script, `homeport tell --app recipes "Lentil soup"` does the same.

## Widgets

Signed in as the admin, you can keep a few things in sight on the desktop. Choose them in the settings.

- **Computer** says whether everything is fine, with battery and memory.
- **Docker** says how many containers run, which one stopped with a mistake, and what they use. It needs `docker: true`.
- **A note** shows its first lines. Things to do can be ticked off right there.
- **A folder** shows what came last, with small pictures.
- **Your own apps** can bring one.

"Put on the desktop" is also in the menus of notes and folders. Hold a widget to move it, and let it go over the dock to take it away. Every device has its own widgets. Those that do not fit on a small screen are left out there.

## Notifications

Signed in as the admin, you are told when something happens. A notice drops out of the control centre, at the top right, and leaves again by itself. The control centre keeps the last ones, and there you also choose who may tell you.

- **Computer** tells you when the battery, the memory or the storage runs out. It needs `computer: true`.
- **Docker** tells you when a container stops by itself, or keeps stopping. One that you stopped is not mentioned. It needs `docker: true`.
- **Your apps**, when one that Homeport started stops by itself.
- **Each app** can [say something of its own](#how-an-app-can-tell-you-something).
- **Commands**, for the end of something long:

```sh
npm run render && homeport tell "The film is ready"
```

**On your phone too.** Open the control centre on the device and turn on "Also on this device". They then arrive while Homeport is closed, and none are sent at night.

- It needs the `https` address, which `homeport connect` gives you.
- On an iPhone or iPad, add the dashboard to the home screen first, and open it from there.
- They travel through the service of the browser's maker, such as Apple or Google. They are encrypted, so it can pass them on but not read them.
- A computer that sleeps cannot tell you anything.

## Files

```yaml
files: true
```

This puts the folders of your Mac into the dock, as far as the user Homeport runs as may see them.

- **Look at it first.** Photos, videos, music and PDFs open right there, on a phone as well: swipe to the next one, pinch to zoom. Also shown are HEIC, TIFF, Photoshop and the RAW files of most cameras. Your browser has to know the video, so MP4 and MOV work and MKV and AVI do not. In a PDF you cannot select text or follow links.
- **Find** a file by its name, everywhere or only in the folder you are in. A few letters are enough, accents do not matter, and words from the names of its folders help: `trip budget` finds `Trip/Budget.csv`. On a computer, press ⌘F. It looks through your home folder, iCloud Drive and other drives, and leaves out what programs keep for themselves, such as `Library` and `node_modules`.
- **Favourites** keep the folders you use most at hand, the same ones on every device. Choose "Add to favourites" in the menu of a folder. They stay right when you rename or move the folder here.
- **Download** a file, or a whole folder and several files at once as a zip. An interrupted download of a file can go on where it stopped.
- **Upload** as many files as you like, of any size. On a computer you can drop them into the window. Nothing is ever replaced: a second `Photo.jpg` becomes `Photo 2.jpg`. A phone has to stay on this page until the upload is done.
- **Tidy up.** Make folders, rename and move. What you delete goes to the Trash of the Mac and stays there until you empty it.
- **Open in Terminal** begins a shell in that folder, if the terminal is on too.
- **macOS asks on the Mac's own screen** the first time Homeport opens protected folders such as Desktop, Documents or Downloads, also when a search goes through them. To allow all of them, add `node` to System Settings → Privacy & Security → Full Disk Access.

> [!WARNING]
> Whoever gets in can read, change and take everything your user can on that Mac, so only the admin can open the files. Choose a strong password, on the Mac, with `homeport password`. The files are off until you turn them on.

## Notes

```yaml
notes: true
```

- **Plain files.** A note is a Markdown file in `Documents/Notes`, a collection is a folder in there, and folders can have folders. Every other program can read and change them too.
- **Looks finished while you write.** Headings, lists, tables, pictures and code look the way they will be read. Only the line you are on shows its signs. The book on top is for reading.
- **Saves by itself.** Without a connection it keeps what you wrote, and saves it when the Mac can be reached again. When a note was changed somewhere else meanwhile, you are asked which one to keep.
- **Links.** Type `[[` and choose a note. A link to a note that does not exist makes it. When a note gets another name or place, the links to it follow, and every note says which others lead to it.
- **Right to left.** Arabic, Hebrew and other such paragraphs run the right way by themselves, also in the middle of an English note.
- **Pictures** can be pasted, dropped, or taken with the phone. They are kept in `Documents/Notes/Pictures`.

With `files: true`, Markdown files in other folders open here too. The first time, macOS may ask on the Mac whether Homeport may use the Documents folder.

Only the admin can open the notes.

## Code

```yaml
code: true
```

- **Projects** live in the folder `Projects` of your home folder, and you can open a folder from anywhere else. A new one in TypeScript, Go or Python begins with a first file that runs and a first test.
- **Scripts** are single files in `Projects/Scripts`, in any of eleven languages. Write one and press Run. The language has to be installed on the Mac; Homeport says when it is not.
- **Run** knows the scripts of `package.json`, the targets of a `Makefile`, and how Go, Rust and Python projects are run and tested. It saves your files first. What you start goes on when you close the page, and its result waits for you. A place like `src/tides.ts:12` in the result opens that line.
- **Changes** since the last commit are marked beside the lines, and shown with old and new lines together.
- **Saving** is up to you: with the button or ⌘S. An orange dot marks what is not saved, and it is still there after you close the page. When a file was changed somewhere else meanwhile, you are asked which one to keep.
- **Find** files and words in the whole project with ⌘P.
- **Mistakes** are underlined while you write, with their number on top. **Suggestions** come with the import they need. ⌘-click a name to go to its definition, and back with the button above; point at it to read what it is.
- **On a phone** a file opens for reading. Tap a name to see what it is and to go to its definition. Edit brings the keyboard, with a row of the signs that code needs.

Mistakes, suggestions and definitions work for TypeScript, JavaScript and Go. Each needs a free program made for that language: TypeScript itself, and `gopls` from the Go team. Code offers to install it into `~/homeport/helpers` when you open such a file, and never does so on its own.

With `files: true`, texts such as `.yml`, `.json` and `.txt` open here from the files, and so does every folder with "Open in Code".

> [!WARNING]
> What you run here can do everything your user can. Only the admin can open it, and it is off until you turn it on.

## The terminal

```yaml
terminal: true
```

This puts the command line of your Mac into the dock: your own shell with your own setup, as the user Homeport runs as.

- **Shells live on the Mac.** Close the window, lock the phone or restart Homeport, and they go on. Open the terminal on another device, and you see the same ones. They end when you end them, or when the Mac restarts.
- **On a phone** there is a row with the keys its keyboard lacks. *Select* shows everything as plain text to copy from.
- **macOS asks on the Mac's own screen** the first time a shell opens protected folders such as Desktop, Documents or Downloads. To allow all of them, add `node` to System Settings → Privacy & Security → Full Disk Access.

> [!WARNING]
> The terminal can do everything you can do on that Mac, so only the admin can open it. Choose a strong password, on the Mac, with `homeport password`. The terminal is off until you turn it on.

## Computer

```yaml
computer: true
```

A sentence at the top says how this Mac is doing, and names what is wrong when something is. Below it are the processor, memory, storage, battery, network and open ports.

- **The last hour and the last day** of each, as a line. It is measured every 15 seconds while Homeport runs, and kept on the Mac.
- **What uses it**, by the names you know: everything that belongs to a program is counted together, and what was started in a project carries the name of its folder.
- **Quit** asks a program to close by itself, as its own menu does, so it can still ask about unsaved work, on the screen of the Mac. Your own apps have Stop instead. What macOS needs has no button, and neither has Tailscale, because without it you could not come back.
- **Open ports** lists the programs that answer on this Mac, with their folder and since when. A server that you started and forgot can be ended there.
- **Stay awake while plugged in** keeps the Mac reachable from your phone. You find it under Battery, and it is off until you turn it on. With its lid closed a laptop still sleeps.

> [!WARNING]
> The admin can quit programs from here, also from far away. The window is off until you turn it on.

## Docker

```yaml
docker: true
```

For those who have Docker on this computer. The containers are listed by project, with their processor, memory and port, and what stopped with a mistake is named at the top.

- **Start, stop, restart and delete** one container or a whole project. A project starts in the order its compose file asks for. Deleting always asks first, and leaves volumes and images alone.
- **Logs** go on as they are written. You can search them, and fetch earlier lines.
- **A terminal inside a container**, when it has a shell.
- **Files** shows what is inside a container, also when it is off. Text and pictures open right there, and files and whole folders can be downloaded. Nothing can be changed.
- **Settings** shows how a container was made: its image, command, ports, volumes and its own settings. What looks like a password or a key stays hidden until you tap Show.
- **Usage** shows its processor and memory over the last hour and the last day.
- **Images** are listed with their size and what uses them. You can download one by its name, see how far it is, and stop it. Images that need an account are downloaded with `docker pull` in the terminal, and show up here too.
- **Run** makes a container from an image. The name, the ports and the volumes are filled in as far as the image says what it needs, with ports that are free. You can add a folder of this computer and settings. Only this computer can reach the ports, unless you tick that other devices may too.
- **Volumes** are listed with their size and what uses them. A tap opens one and shows its files. For a volume that no container uses, Homeport makes a small container that is never started, and deletes it right after. An image or a volume that is in use cannot be deleted.
- **Clean up** shows what nothing uses any more, and how much space it takes: containers that are off, old versions of images, the build cache and networks. Images and volumes are listed too, but are only deleted when you tick them, because what is saved in a volume is lost for good. Only what the list showed is deleted.
- **Docker itself** can be started, stopped and restarted when it is Docker Desktop. Hold or right-click its icon for this and for Clean up. With another Docker, everything else works.

> [!WARNING]
> The admin can delete containers, images and volumes from here, and run new containers with any folder of this computer, also from far away. Whoever can use Docker can do almost anything on this computer. The window is off until you turn it on.

## Make it yours

<img src="docs/images/settings.jpg" alt="The settings beside the desktop, with a choice of seven backgrounds, over an aurora at night" />

The settings hold the background and its light, the theme, an accent colour, eight fonts, the clock, the dock and motion. They are saved on each device, so your phone and your laptop can look different.

**The dock.** Until you choose, it fills itself. To decide yourself, hold an icon (or right-click it), in the dock or in "All apps":

- Its menu adds it to the dock, takes it out, or hides it.
- Keep holding and move it to change the order, to pull it into the dock, or out of it. With a mouse you can drag at once.
- What is hidden is neither in the dock nor in "All apps". Apps can still be opened, started and stopped in the control centre, and the settings list everything that is hidden.

**Your own logo.** Put a picture into `~/homeport` and name it with `logo:`. It can be an SVG, PNG, JPEG or WebP; an SVG or at least 512 × 512 pixels looks best. It becomes the icon in the browser and on the home screen, and stands with the name of your dashboard on the picture that a chat shows for a link. A finished square tile is used as it is, and a sign on a transparent ground gets a tile to stand on.

- A phone keeps the icon it had when the dashboard was added to the home screen. Remove it and add it again to see the new one.
- The picture for a link only shows up where your own device makes the preview. Services that make it on their own servers cannot reach an address in your tailnet.

## Who can see what

- Homeport only listens on `127.0.0.1`, so other devices get in through Tailscale alone. Let your apps listen there too, and not on `0.0.0.0`.
- Everybody who can reach that address in your tailnet can see the dashboard and open the apps. Starting and stopping them needs the admin password. If an app has to be private, it needs a sign-in of its own.
- Only add apps you trust. They share one address, so the code of an app could use your admin sign-in while you are signed in, and with it your files, your notes, your code, the terminal, the programs that run and Docker.

## Commands

| Command | What it does |
| --- | --- |
| `homeport setup` | Gets everything ready, one step at a time |
| `homeport start`, `stop`, `restart` | Controls Homeport itself. Your apps are left alone. |
| `homeport status` | Shows Homeport, its address and your apps |
| `homeport open` | Opens the dashboard |
| `homeport connect` | Sends your Tailscale address to Homeport. Asks before it replaces something. |
| `homeport password` | Sets the admin, who may start and stop apps and open the files, the notes, the code, the terminal, the computer and Docker |
| `homeport app list`, `app start <app>`, `app stop <app>` | Controls your apps, without signing in |
| `homeport tell <text>` | Shows a message on the dashboard and your devices. `--title` and `--app` are optional. |
| `homeport logs`, `doctor` | Shows today's log, checks that everything is there |
| `homeport uninstall` | Removes Homeport and keeps your config |

After upgrading Node.js with a version manager such as nvm, run `homeport restart` in a new terminal, so that apps are started with the new one.

## Development

```bash
npm install
npm run dev
```

This runs Homeport on port 4710 with its own home in `~/.homeport-dev`, and the dashboard with hot reload on http://127.0.0.1:4712. An installed Homeport is not touched.

`npm test` runs the tests, which need nginx, and `npm run typecheck` checks the types. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains how it is built, and how to add a background or a font.

Ideas and bug reports are welcome as [issues](https://github.com/abdelrahman146/homeport/issues).

## License

[MIT](LICENSE). The font Urbanist in `assets/fonts` has a license of its own, the [SIL Open Font License](assets/fonts/LICENSE).
