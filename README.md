# Mermaid Node Focus

Focus on one node of a Mermaid flowchart: click it and its direct links light up while the rest of the diagram fades. The plugin also opens rendered diagrams in a fullscreen viewer and exports them.

![Demo](assets/demo.gif)

- **Node focus**: click a flowchart node to highlight the edges, edge labels and nodes directly connected to it. Outgoing edges turn orange, incoming edges blue, and the rest of the diagram fades.
- **Hover toolbar**: hovering a diagram shows buttons to open the viewer, copy it as PNG or save it as PNG.
- **Fullscreen viewer**: zoom (5% to 2000%) around the pointer, drag to pan, fit to window, show at actual size, and switch to system fullscreen. Node highlighting works here too.
- **Export**: copy as PNG to the clipboard, or save as PNG or SVG. PNGs are rendered at 3x resolution (lowered automatically for very large diagrams) on the current theme's background color.
- Works in Live Preview and Reading view. Your notes are never modified. Desktop only, requires Obsidian 1.15 or later.

## Usage

1. Hover a rendered Mermaid diagram; a small toolbar appears at its top corner.
2. Click a node in a flowchart to highlight its links. Click the same node again, click empty space in the diagram or press Esc to clear the highlight. Nodes that contain links still open the link.
3. Click **Open in viewer** to inspect a large diagram.

Viewer controls:

| Action | Input |
| --- | --- |
| Zoom | Scroll wheel or pinch, `+` / `-` |
| Pan | Drag, or swipe horizontally on a trackpad |
| Fit to window | `0` or double-click |
| Actual size (100%) | `1` |
| System fullscreen | `F` |
| Close | `Esc` or `Cmd/Ctrl+W` |

The viewer toolbar also has **Copy PNG**, **Save PNG…** and **Save SVG…**.

## How it differs from similar plugins

Several community plugins make Mermaid diagrams easier to view. This comparison is based on their READMEs; check each project for its current features.

- **Node focus is the point here.** Click a node and its incoming links (blue) and outgoing links (orange) are highlighted, with the rest faded. [Mermaid Flow Enhancer](https://github.com/itsnikolay/obsidian-mermaid-flow-enhancer) highlights the ancestors of a hovered or focused node, and [Mermaid Flowchart Navigator](https://github.com/yuyu04/mermaid-flowchart-navigator) highlights the path to an outcome; neither describes a per-node incoming/outgoing split.
- **Zoom and pan viewers** such as [Zoomdrag](https://github.com/ssentiago/zoomdrag) (any SVG or image) and [Mermaid Viewer](https://github.com/realcoderandom/obsidian-mermaid-viewer) (fullscreen canvas) focus on viewing. Mermaid Node Focus has a fullscreen viewer too, and adds node focus and PNG/SVG export.
- **[Mermaid View](https://github.com/weppos/obsidian-mermaid-view)** adds `.mermaid` / `.mmd` file support with a built-in editor; Mermaid Node Focus works on the diagrams already in your notes and does not add a file type.
- **[Mermaid Tools](https://github.com/dartungar/obsidian-mermaid)** is a toolbar for inserting Mermaid syntax while writing; Mermaid Node Focus is for reading a finished diagram.

## Commands

Commands act on the diagram you hovered last in the active note, or on the first diagram in the note. They only appear when the note contains a rendered diagram. No default hotkeys are assigned.

- **Open diagram in viewer (last hovered, or first in note)**
- **Copy diagram as PNG**
- **Save diagram as PNG…**

## Data

The plugin has no settings and stores no data of its own. Saved images go where you choose in the system save dialog (your Downloads folder by default); if the dialog is unavailable, they are saved to the current note's attachment folder. Copy PNG writes to the system clipboard. Nothing leaves your device: the plugin makes no network requests.

## Limitations

- Node highlighting only works on flowcharts drawn by Obsidian's built-in diagram renderer, and only for directly connected nodes.
- The plugin relies on the HTML structure of rendered diagrams. A future Obsidian change to diagram rendering may hide the toolbar or disable highlighting until the plugin is updated.

## Installation

From Obsidian: **Settings → Community plugins → Browse**, search for "Mermaid Node Focus".

Manual: download `main.js`, `manifest.json` and `styles.css` from the latest release into `<vault>/.obsidian/plugins/mermaid-node-focus/`, then enable the plugin.

## Credits

Written from scratch on the Obsidian API; no third-party code is bundled. Icons come from the Lucide set that ships with Obsidian.

## License

[MIT](LICENSE)
