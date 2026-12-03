# PDF-style Sticky Notes

Add sticky notes to any text in your Markdown notes, the way PDF editors do. Select a word, add a note, and a small icon appears beside it. Click the icon to open a popup where you write the note. Hover over the icon to see a quick preview.

## Features

- **Note icon and popup.** Select text, run the command, and write in a yellow popup. Press `Esc` or the close button to close it. Closing never deletes the note.
- **Hover preview.** Hover over the icon (desktop) to read the note without opening it.
- **Live-preview editor in the popup.** Bold, italic, underline, strikethrough, highlight, headers, bullet lists, inline code and `[[links]]` are rendered while you type. Typing `[[` suggests note names, and clicking a link opens the note (it is created if it does not exist yet).
- **Per-note style.** Pick a color, one of 9 icons and an opacity for each note. "Set current" saves the style as the default for new notes.
- **Movable.** Drag the popup by its header. Drag the icon to another position in the editor. Lock a note to freeze its icon position and make its text read-only.
- **Popup menu.** Hide pop-up note, reset its location, copy text, and delete.
- **Mobile friendly.** Works on Obsidian mobile (the hover preview is desktop only).

## Usage

1. Open a note and select some text, or place the cursor where the note should go.
2. Run the command **Add sticky note to selection**, or right-click and choose **Add sticky note**.
3. Type your note in the popup. It is saved automatically.
4. Click the icon later to reopen the note. Right-click the icon to open or delete it.

The command has no default hotkey. To add one, go to **Settings → Hotkeys** and search for "Add sticky note".

## Where notes are stored

Notes live inside the Markdown file itself, as a small marker placed after the text:

```
{sn:ID|NOTE TEXT|COLOR,ICON,OPACITY}
```

`ID` is a base-36 timestamp, which also gives the creation date. The note text is percent-encoded so special characters are safe. The style part is omitted when it matches the default.

Because everything is plain text in your note, your notes stay portable and are included in sync and backups. If you disable the plugin, the markers show as raw text.

## Limitations

- Works in Markdown notes only. It does not annotate PDF files.
- In Reading view, notes show as icons, but moving an icon by dragging is not supported there.
- The plugin is not designed for notes that contain the characters `{sn:` for other purposes.

## Installation

### From the community directory

Open **Settings → Community plugins → Browse**, search for "PDF-style Sticky Notes", then install and enable it.

### Manually

1. Download `main.js`, `manifest.json` and `styles.css` from the latest release.
2. Put them in `<your vault>/.obsidian/plugins/pdf-sticky-notes/`.
3. Reload Obsidian and enable the plugin under **Settings → Community plugins**.

## Privacy

The plugin makes no network requests, collects no data, and only reads and writes the notes you add it to.

## License

MIT
