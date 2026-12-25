# Changelog

## 2.2.0 - 2026-12-25

- **Move images out of a layout.** In Live Preview, hover over an image and click the move-out button to place it below the layout. You can also drag it above or below the frame. Tapered markers show where it will land when you rearrange a row or column.
- **Remove just one embed.** Click the trash button, select the image and press Delete, or use the context menu. The attachment stays in your vault. Moving or removing an image takes one undo to reverse. When the last image leaves a layout, any text in the side column stays in the note.
- **Scroll and rearrange images by touch.** Swipe over an image to scroll. Tap it to show the toolbar, then drag the six-dot handle to move it. Tap outside to hide the controls or double-tap the image to open it.
- **Resize by touch.** The layout handles sit on the frame. Corner resizing follows the main direction of your gesture, with smoother previews on Android.

## 2.1.0 - 2026-12-12

- **Faster image pasting.** With automatic conversion on, screenshots and file batches with a known count become layouts as soon as Obsidian inserts the last attachment. This removes the extra 300 ms wait.
- **Paste image embeds directly.** Pasting images on their own lines now creates or joins a layout. Appending consecutive image embeds keeps the viewport steady. Inline images and text mixed with images stay unchanged.
- **Maximum images per row when appending.** Choose 1–8 images per row (default 4). Paste or drop images one at a time. When a row fills up, the next image starts a new row in the same layout. Existing rows stay intact.
- Set the alignment and maximum width of new single-image layouts. Small images stay at their original size and explicit embed widths take priority. The frame starts at the displayed image width and stays in place when you shrink the image. Turn off **Append consecutive single images** to keep pasted or dropped images separate. Use **Reset embed size** to clear manual sizing ([#64](https://github.com/Yi-luo-hua/obsidian-adjustable-media/issues/64)).
- Choose the default alignment of narrow, non-floating layouts in the plugin settings. Layouts with a saved position continue to use it.
- Extend each side of a media layout's highlight by 0–24 px with **Media layout side padding**. The default is 0 px. Media sizes, paragraph spacing, and the pane's scrollable area remain stable ([#65](https://github.com/Yi-luo-hua/obsidian-adjustable-media/issues/65)).
- Add **Use alt text as captions** (off by default). Images and videos in layouts without a caption of their own show the alt text of `![text](…)` or the alias of `![[…|text]]`, with sizes and bare file names left out. The text is read when drawing and never copied into the layout settings ([#59](https://github.com/Yi-luo-hua/obsidian-adjustable-media/issues/59)).
- Resize small images smoothly, including images with long captions. The resize handle follows the image corner, and the caption wraps to the image width.

## 2.0.0 - 2026-12-04

- **Consistent multi-item rows.** Images and other media use the same proportions in Live Preview, Reading View, and exports. Rows without a saved height fill the available width. Resize handles start from the displayed dimensions.
- **Export preview and PDF pagination.** Open **Export preview…** from the note menu to inspect paper size, margins, scale, and page guides before opening Obsidian’s PDF export dialog. The preview flags floats and media/text columns that need to reflow. PDF export also improves list wrapping beside floats and preserves Better Export PDF block anchors.

  ![The Export preview command in the Obsidian note menu](https://raw.githubusercontent.com/Yi-luo-hua/obsidian-adjustable-media/2.0.0/docs/releases/2.0.0-export-preview.png)

- **PNG export on desktop.** Preview and save a full note or a selection with **Export as PNG** or **Export selection as PNG…**. Save to a file or to your vault’s attachment folder. Long notes split into multiple images automatically. PNG can include live web embeds and video frames. PDF uses clickable cards for web embeds in layouts.
- **Static export API.** Integrations can use `plugin.api.exportV1` to render a note snapshot into a container in continuous or paged mode.
- **Copy and refresh media.** Copy an image or its Markdown embed from a layout item. `Ctrl/Cmd+C` copies the embed when a layout item is focused and copies the image in the image viewer. In-place vault attachment edits refresh displayed media, Callout images, and the open image viewer.
- **Swap, merge, and detach text.** Swap media with its text column, combine a standalone text box and a media layout, or drag a text column out to create a standalone text box. These actions support one-step undo.
- **Updated bilingual guides.** The feature examples now cover the new workflows, and the Agent guides document the Markdown layout syntax with examples. ([#58](https://github.com/Yi-luo-hua/obsidian-adjustable-media/pull/58), [#60](https://github.com/Yi-luo-hua/obsidian-adjustable-media/pull/60))

Existing layouts require no migration. Multi-item rows without a saved height may appear at a different height. The minimum Obsidian version remains 1.5.0.

## 1.2.0 - 2026-11-27

- Arrange PDF++ rectangle selections alongside other media. Resize them, adjust column widths, float the layout, and add captions. In Live Preview, right-click a standalone selection to wrap it or drag it into an existing layout. Requires [PDF++](https://github.com/RyotaUshio/obsidian-pdf-plus) ([#50](https://github.com/Yi-luo-hua/obsidian-adjustable-media/issues/50), [#55](https://github.com/Yi-luo-hua/obsidian-adjustable-media/pull/55)).
- Keep Live Preview responsive in notes with many PDF++ crops by starting their rendering as they enter the viewport ([#52](https://github.com/Yi-luo-hua/obsidian-adjustable-media/pull/52)).
- Fix scroll jumps around horizontal rules after consecutive floating layouts ([#53](https://github.com/Yi-luo-hua/obsidian-adjustable-media/pull/53)).
- Keep layout previews stable while dragging a text selection across them in Live Preview. Apply the usual source reveal behavior when the mouse button is released ([#54](https://github.com/Yi-luo-hua/obsidian-adjustable-media/pull/54)).

## 1.1.0 - 2026-11-18

- Wrap remote Markdown images from their context menu in Live Preview on Obsidian 1.6.0 and later. Drag them into layouts and resize them, including images served from URLs without recognized image extensions. Existing layouts keep their media rows, text columns, and captions ([#46](https://github.com/Yi-luo-hua/obsidian-adjustable-media/pull/46)).
- Restore layout controls and image proportions on startup when an incomplete plugin update leaves `styles.css` missing or empty ([#47](https://github.com/Yi-luo-hua/obsidian-adjustable-media/pull/47)).

## 1.0.0 - 2026-11-16

- Freely position a narrow, non-floating layout horizontally in Live Preview by dragging its top handle. The position is saved with the layout and used in Reading View and PDF exports ([#42](https://github.com/Yi-luo-hua/obsidian-adjustable-media/issues/42)).
- Set a custom outline and glow color under **Layout border color**, or restore Obsidian’s accent color.
- Preserve consecutive blank lines after floating layouts in Reading View so the following text wraps around the media the same way as in Live Preview.
- Keep the editor visible while Reading View lays out an edited note with floats, avoiding a brief blank or partially rendered frame on the first switch.
- Fix decorated horizontal rules in Live Preview being clipped or covered by the next active line in Maple. Keep the caret at normal text height on empty lines whose height follows paragraph spacing, including with Cursor-Smith ([#44](https://github.com/Yi-luo-hua/obsidian-adjustable-media/issues/44)).

## 0.9.8 - 2026-11-15

- Add a caption below an entire media layout from its context menu. Layout captions support Markdown, numbering, alignment, and font size.
- Add an option to show layout borders in Reading View. It is off by default.

## 0.9.7 - 2026-11-13

- Fix Live Preview jumping when typing directly before a fenced code block in a note with image layouts. Paragraph spacing updates immediately when editing a Setext heading underline or a closing fence, and line breaks keep spacing at untouched boundaries stable ([#43](https://github.com/Yi-luo-hua/obsidian-adjustable-media/issues/43)).
- Align spacing above image layouts at the start of a note and after floating layouts between Live Preview and Reading View.
- Turn off persistent layout border highlighting by default. Borders still highlight on hover or while editing a layout. Saved choices are respected.

## 0.9.6 - 2026-11-09

- Set the font size of each image caption to Default, 125%, 150%, or 200% from the caption editor ([#40](https://github.com/Yi-luo-hua/obsidian-adjustable-media/issues/40)).
- Fix images on the same line stacking vertically inside Reading View layouts when using the Underwater theme.
- Keep Obsidian's row, column, and sort actions alongside **Wrap in a layout** when right-clicking a table cell in Live Preview, including while editing or selecting text in the cell ([#41](https://github.com/Yi-luo-hua/obsidian-adjustable-media/issues/41)).

## 0.9.5 - 2026-11-07

- Fix horizontal rules failing to end text wrapping after image-only floating layouts.
- Align paragraph spacing, list indentation, ordered markers and narrow-column wrapping between Live Preview and Reading View while preserving native editing.
- Improve reading-position stability during view switches and reduce image and rule flicker, redundant rendering and pauses.
- Fix unfinished web layouts during mode switches and subsequent navigation from outlines or search results.

Validation and platform boundaries: [0.9.5 release preparation](docs/releases/0.9.5-readiness.md).

## 0.9.4 - 2026-11-05

- Add iframe web embeds to media layouts, including videos and maps, independent sizing, captions and text wrapping ([#38](https://github.com/Yi-luo-hua/obsidian-adjustable-media/issues/38)).
- Drag web components into layouts or move them out through their handle menu. Click a handle to open the menu; click it again or elsewhere to close it. Preserve original embed code and one-step undo.
- Fix web layout reading display, list ownership and compact-row resize jumps. Keep web embeds as links in PDF exports.
- Fix an editor initialization error that could interrupt opening a new document.

Validation and platform boundaries: [0.9.4 release preparation](docs/releases/0.9.4-readiness.md).

## 0.9.3 - 2026-11-02

- Add local Excalidraw drawings to media layouts ([#36](https://github.com/Yi-luo-hua/obsidian-adjustable-media/issues/36)), including side-by-side placement, text wrapping, resizing, captions and drag handles. Double-click a preview to open its drawing. Requires the Excalidraw plugin to be enabled.
- Refresh Excalidraw previews after drawing saves and light/dark theme changes, and render drawings inside explicit text layouts. Preserve original embeds, aliases, dimensions and partial references without generating SVG files in the vault.
- Add Wrap in a layout to native Markdown tables' live-preview context menu. Wrap the complete table in the existing text-layout format, preserving its source, native row/column/sorting actions and one-step undo. Table-specific media resizing is outside this release.

Verified on Windows / Obsidian API 1.14.5 / the default theme with Excalidraw 2.29.0 in the dedicated test vault. Mobile devices, the reported macOS environment, other themes and complete PDF export were not retested. See `docs/releases/0.9.3-readiness.md`.

## 0.9.2 - 2026-10-24

- Keep new layouts rendered in live preview after wrapping images or selected content. Place an affected cursor on a blank line after the converted content, including at the end of a note; preserve one-step undo and the cursor on redo.
- Wrap only the clicked image when it shares a normal paragraph line with text. Keep surrounding text outside the layout and preserve the original embed, aliases and dimensions.
- Cancel image-menu conversion if the note changes or the original image widget disappears while the menu is open.

Verified with real image context-menu input on Windows / Obsidian 1.14.5 in the dedicated test vault, including the S6 reproduction, source preservation, undo and redo. Mobile devices, other themes and PDF export were not retested for this patch. See `docs/releases/0.9.2-readiness.md`.

## 0.9.1 - 2026-10-22

- Fix media-and-text layouts being stuck at full width (#34). Resize the outer frame independently of the media column, preserving existing media shares, text and embeds.
- Align narrower media-and-text layouts to the left, center or right; text reflows without changing its font size.
- Fix the delayed live preview jump after Enter continues an indented code block with a Tab or sufficient spaces (#27).

The two fixes were verified with real input on Windows / Obsidian 1.14.4 / the default theme. Mobile devices, Obsidian 1.12.7, other themes and PDF export were not retested for this patch. Release preparation and validation are recorded in `docs/releases/0.9.1-readiness.md`.

## 0.9.0 - 2026-10-20

- Add layouts inside Canvas text and Markdown file cards, including media, Mermaid diagrams and editable text columns. Keep each card's edits and previews independent.
- Add a resize handle for standalone images inside Callouts in live preview. Preserve the original embed and apply saved widths in reading view and PDF export.
- Add Wrap in a layout to standalone Mermaid diagrams' context menu in live preview.
- Fix layout handles being clipped or unclickable under theme overflow rules. Audit the main CSS of all 901 themes in the official directory and check 342 rendering combinations across 57 theme styles.
- Align full-width layout content with surrounding text in live preview, reading view and PDF export.
- Fix images linked through external file URLs in layouts and the image viewer.

Canvas support covers layouts within individual cards; cross-card layout dragging, bulk removal from Canvas text cards and Canvas cross-reference navigation are outside this release. Callout resizing applies to standalone image lines. Existing Windows feature checks are recorded in `docs/STATUS.md`; mobile devices and a complete theme matrix were not retested for 0.9.0.

## 0.8.2 - 2026-10-15

- Fix consecutive blank lines disappearing and line numbers overlapping away from layouts in live preview.
- Fix figure, table and equation reference clicks and navigation after switching views (#23).

## 0.8.1 - 2026-10-14

- Fix layout handles being clipped or unclickable outside the frame in Windows live preview, including notes without floating layouts.
- Preserve multiple blank lines immediately above and below layouts in live preview. Consecutive floating layouts retain their existing behavior when separated by a single blank line.
- Keep layout dimensions, original Markdown and reading view/PDF whitespace behavior unchanged.

Validated in Windows / Obsidian 1.14.4 with real mouse resizing, cancellation and one-step undo. Mobile devices and other themes were not retested for this patch.

## 0.8.0 - 2026-10-11

- Add Mermaid diagrams as independent layout items, with image/video mixing, column and row resizing, frame scaling, captions, reordering and moves between layouts.
- Drag an ordinary Mermaid diagram directly into an existing layout. Move the complete original fence in one validated transaction; cancellation writes nothing and one undo restores both source and destination.
- Enable mobile installation on Android, iPhone and iPad. Add visible 44px diagram grips for touch dragging while keeping page scrolling available on diagram bodies and preserving native source editing.
- Wait for native Mermaid drawing before revealing diagrams or measuring proportions. Refresh changed diagram code in reading view and retain asynchronous PDF rendering.
- Keep diagram proportions after resizing, stop late diagram observers when their view closes, preserve diagrams inside lists, and allow scrolling on diagram content near the corner grip.
- Hold a standalone diagram's body to drag it on mobile without selecting its text; quick swipes still scroll. Accept drops in the band beside a layout's frame, with a visible insertion indicator.
- Integrate recent pane/view synchronization, host paragraph boundaries, layout readiness and retained-media fixes alongside the published manual columns and highlight behavior.
- Fix text caret placement on older Android WebViews, mobile input/focus handling, iOS video first frames and inline playback, and whitespace taps that misplaced the caret.
- Keep existing V2 notes unchanged. New diagram layouts explicitly use `v:3, kind:"media"`; older plugin versions that do not understand this format retain its source and disable layout writes.

Existing mobile device results and new integration validation are recorded separately in `docs/plans/layout-redesign/mobile-adaptation.md`. Complete float planning, drag animation and grouped layouts remain outside this release.

## 0.7.3 - 2026-10-10

- Add manual text columns using a standalone, unindented +++ line inside text layouts. Each segment stays in its own equal-width column, with independent content height, up to four columns.
- Add Insert column break in the command palette, with undo support. Layouts without markers keep automatic column balancing.
- Share manual column rendering across live preview, reading view and PDF export; preserve code, math, comments and original embeds.
- Fix clicks from a text editor into another layout revealing source instead of editing text. Switch between a layout's text columns through the normal write checks.
- Keep the current text editing focus and selection when clicking frame padding, column warnings or empty space near a handle.
- Create offline manual column examples from the release notes, in Chinese or English to match the interface language. Repeated creation uses a fresh folder without overwriting existing notes.

Desktop only. This patch builds on the published 0.7.2 source and retains its highlight option, divider improvements and update notes.

## 0.7.2 - 2026-10-09

- Double-click a row divider to restore column widths to the media proportions.
- Keep images fitted consistently after resetting column widths, so starting a small divider drag does not abruptly switch from cropping to fitting the whole image.
- Dragging the frame's right edge keeps single images at their size; corner resizing still scales them.
- Add Keep layout borders highlighted, enabled by default. Turn it off to highlight a layout on mouse hover or while its source or text column contains the editing caret.
- Show offline release notes once after updating, with a View release notes command to open them again. First-time users continue to see the feature guide without a second automatic popup.

Desktop only. The note format remains V2; no migration is needed.

## 0.7.1 - 2026-10-05

- **Add text on the left/right** is no longer offered for a floating layout. Text beside media stops a layout from floating, so the editor used to close after the first letter typed and the layout jumped; choose **No text wrap** first.
- **Move out of layout** keeps the moved embed a paragraph of its own. Moved out of a floating layout, it used to join the paragraph the layout wraps and take over the float's position.
- Dragging a layout, an image or a file no longer redraws every layout and discards their measured heights; the moved layout keeps its dimmed look while it is dragged.
- **Merge with the next layout** refuses to merge when the next layout has block settings (width, wrapping, alignment or settings from a newer version) that the first one does not share, instead of silently dropping them.
- **Wrap selection in a layout** no longer takes in the line after a selection of whole lines that ends at the start of that line.
- References to figures, tables and equations can be clicked in pop-out windows too. Links, handles and menus inside layouts in pop-out windows are recognized there as well.
- While the source of a floating text box is shown, the float beside it shows the box's text and numbered captions instead of an empty frame, so the note keeps wrapping around it.
- Wrapping, the image menu and automatic conversion leave indented media lines alone: they belong to a list item or an indented code block, and wrapping them took the image out of the list or turned code into a layout. Selected together with text, they now stay text in a text box, verbatim, and a selection that starts on an indented line is not wrapped.
- Notes with many floating layouts no longer recompute every layout's offset on each cursor move.
- A layout whose `rows` setting is not a list of objects is now shown read-only with a warning, like other unreadable settings. It used to be editable, and the next edit silently dropped those row settings.
- Reading view and live preview take for a cross-reference label exactly what numbering counts as one: `{#fig:a.}`, whose dot ends the sentence, is left as written.
- The cache of media sizes used to keep layouts steady while images load is now limited instead of growing for the whole session.
- Text in a layout's text column that cannot be saved (its frame is red) is no longer thrown away without asking. Press Esc twice to give it up; clicking elsewhere leaves the editor open with its red frame, to fix the text later, also while lines are added or removed above the layout. If the editor goes away anyway (reading view, another note, or the layout changed elsewhere), the draft is kept until Obsidian restarts and comes back the next time you edit that column, unless the column was changed elsewhere meanwhile. Identical blocks in a note never take each other's editor or draft: where it cannot tell which one a draft belongs to, it is not kept or not restored, with a notice.
- The command palette, quick switcher and settings open with their hotkeys while a text column is being typed in. Other hotkeys still stay away from the column, as before.
- Media dropped or pasted below a floating layout get a layout of their own instead of joining the floating one.
- Typing in a note without layouts or cross-references no longer reads the whole note on each keystroke, and moving the cursor in a note with references no longer does either.
- Opening a note no longer draws each of its layouts twice.

Unsaved drafts are kept only in memory for the current plugin session; restarting Obsidian or reloading the plugin clears them. Retention and recovery require an unambiguous block match and retained buffer context. The note format remains V2; no migration is needed.

## 0.7.0 - 2026-10-01

- Keep layout edits tied to the intended block when identical blocks move, and reject edits whose original source or dependencies have changed. Layout commands and automatic media conversion use the same source validation; blocks with unreadable settings keep their comments and cannot be unwrapped.
- Synchronize reading panes independently, refresh layouts when surrounding wrap text changes, and retain updates while a pane's host is delayed. An empty section source is resolved through its own pane.
- Unrelated paragraph edits now confirm retained reading sections without redrawing the whole note. When deleting an earlier media row or moving a section into another block changes its row settings, reinstall that section with the correct height and captions.
- Keep layout dimensions separate for each pane, width and rendering mode; invalidate measurements after font, theme or width changes, and discard stale callbacks. Media loading requests local measurements, and failed Markdown rendering is not counted as complete.
- Reduce layout snapshot overhead and redundant reading-view work while preserving the existing neighbor-anchor compensation for floating layouts.

The note format remains V2; no migration is needed. Full lifecycle validation, the complete float planner and new group layouts remain future work. Targeted Obsidian 1.13.7 validation and measured limitations are recorded in `docs/STATUS.md` and the layout implementation records.

## 0.6.1 - 2026-09-24

- Dragging a floating layout could make Obsidian repeatedly unresponsive; layouts that share a document position no longer recompute their wrap gap in a feedback loop.
- A floating layout dropped after an earlier float now lands where the pointer is, measured from the block's actual rendered height instead of its anchor line.
- Adjacent left and right floating layouts that share an anchor now keep independent positions: dragging one no longer pushes the other along, and a float dragged up past its neighbor leaves that neighbor at its original height, even in a chain of three or more alternating floats.

## 0.6.0 - 2026-09-22

- Add an offline Chinese and English feature guide that walks through the plugin's core layouts step by step — side-by-side media, text beside media, text wrap and float, multi-column text with academic cross-references, and video — with bundled sample figures and a short teaching video. Open **Feature examples** from the command palette, or create an editable copy with its media. The guide appears once for new installs and existing users receiving it for the first time; ordinary later updates do not reopen it.
- Add an interface-language setting (Follow Obsidian, Chinese or English) for the plugin's menus, settings and notices.
- Match separator and equation spacing between Live Preview and Reading View, refresh references in Live Preview callouts, and fix PDF numbering, wide-table clipping and unnecessary page breaks in text layouts.

## 0.5.0 - 2026-09-21

- In Live Preview and Source mode, a valid text selection now adds **Wrap selection in a layout** to the editor context menu. The same command remains available in the command palette and can be assigned a custom shortcut under **Settings → Hotkeys**; the plugin does not set a default shortcut.
- Moving, resizing or using the right-click menu on a layout — and undoing or redoing the gesture — no longer scrolls the note to its own cursor, which used to push the layout out of view and close its editor when the cursor was far away. Ordinary typing, undo and redo keep their previous behavior.
- PDF export now draws layouts: media, text columns and their wrap settings appear as they do on screen, instead of only the plain embeds. Notes without layouts export exactly as before.
- A layout can no longer be dropped inside a fenced code block, or into an unclosed code fence, equation, comment or frontmatter at the end of the note. A code fence now clears a floating layout beside it, so its background and width are no longer cut by the image.
- In reading view, a wide table beside a floating layout scrolls horizontally in place instead of being squeezed below the layout.
- A layout with text beside its media now has the same width in reading view and in live preview, so its text wraps identically in both, and centered or bottom-aligned media no longer shift with the height of the text.
- Expanding the source of a layout with text beside its media keeps the read-only preview in place, so the images no longer jump from beside the text to below it.
- Numbered captions and equations: two adjacent single-line equations now each get their own number, and a caption's number no longer leaks into a heading, list, quote or table right after it.

## 0.4.0 - 2026-09-17

- Text boxes: a layout block with text and no media is now a layout of its own, drawn as one column of Markdown at the layout's width. Like media, it can float left or right with the note's text wrapping around it (`wrap`, `skip`), and be moved as a whole. In live preview, click its text to edit it, drag its frame's edge to set its width, and right-click it to choose the wrap or to remove the box and keep its text. Older versions of the plugin show such blocks as plain Markdown and never change them.
- The wrap command (now **Wrap selection in a layout**) also takes lines with text: they are wrapped as they are, into a text box, or into text columns beside the media selected with them. Code, math and comments go in with the text; a selection that would not read back as one layout is refused.
- Reading view draws a layout with text in the section of its opening comment. Drawn in the section of its first line, it was wiped when that line was a heading, and, floating, it was narrowed when that line started a table.
- Text ending in a list gets a blank line above a layout's closing comment, whether written by the wrap command or typed in the layout. Without it, reading view took the comment and the text after the layout into the list.
- Paper drafts: a text box can flow through 2–4 balanced columns, with its own column gap, text alignment (justified included) and text size, and a narrow layout can sit in the middle or on the right. Choose them under **Text settings…** in the layout's menu. New layout settings `type`, `cols`, `gap`, `textAlign`, `size` and `align`.
- Code, math and comments may now be written inside a layout block, as part of its text. With `"type":"text"`, media lines inside a text box are figures in its text.
- Numbered figures, tables and equations, with references, written as pandoc-crossref reads them: `{#fig:name}` and `{#tbl:name}` at the end of a caption, `\label{eq:name}` in an equation, `@fig:name` in the text. Captions in layouts are drawn as Markdown. A new setting picks English or Chinese numbers.
- Fix text typed in a layout closing the layout's editor when the note's cursor was far away, or when the layout was tall, and fix the caret landing at the end of English text when a layout's text is clicked.
- Tall layouts keep their height while live preview scrolls.
- Reading view draws layouts and numbers in sections Obsidian gives without the note's text, and draws open notes again once the plugin is enabled, so it no longer falls back to plain Markdown until the note is edited.
- In columns, headings stay with the text after them, and figures, tables, equations and their captions are not split between columns.
- A blank line between two floating layouts no longer pushes the second one a line down in live preview.

## 0.3.1 - 2026-09-15

- Reading view finds the notes with floating layouts without a `:has()` selector, which can slow down style updates in long notes. The stylesheet uses `!important` only where it must override Obsidian's own.

- Synchronize reused reading-view sections when adding the first floating layout or removing the last, independently in each pane.

## 0.3.0 - 2026-09-15

- Improve reading-view wrap measurements across virtualized sections and after media loads. Some first-pass scrolling jumps remain; see `docs/STATUS.md` and `docs/DESIGN.md` for the measured limits.
- Remove a folded layout's float stand-ins, and restore them when its heading is expanded.
- Suppress link completion while editing a target with an existing alias or image-size suffix, preserving that suffix unchanged.
- Fix whole-layout dragging for duplicate blocks and drops immediately after closed code, math, comment and frontmatter sections.

- Text wrap, like LaTeX's `wrapfigure`: a layout can float to the left or right of the note's own text. The paragraphs, lists, quotes, headings, code and tables after it wrap around it and continue at full width below it, in reading view and live preview. Choose **Float left, wrap text**, **Float right, wrap text** or **No text wrap** in the right-click menu. New layout settings `wrap` and `skip`; older versions of the plugin show such layouts without wrapping and keep the settings.
- Text beside the media, like side-by-side minipages: text written in a layout before its media shows in a column on their left, text after them in a column on their right. It is ordinary Markdown and always stays exactly as you wrote it; the layout's width is the width of its media column. In live preview the text is typed right in the layout, in the look of live preview: headings, bold text and links keep their styles, lists their bullets and tasks their boxes, inline math and images show rendered, wrapped list items and quotes go on under their text, and markers show only where the cursor is. Click the text to edit it, or right-click an image and choose **Add text on the left** or **Add text on the right**. The keys work as in the note: Tab indents, Enter continues lists, brackets pair up as Obsidian's settings say, `[[` suggests links, and Obsidian's commands for formatting, links, lists, tasks, quotes and headings work on the hotkeys you gave them. Esc or a click elsewhere finishes. Input methods, undo and redo work as in the note. The same menu lines the text up with the media at the top, in the middle or at the bottom (new setting `valign`). A layout with text does not float and is not merged with other layouts. Older versions of the plugin show such layouts as plain Markdown and never change them.
- Layouts can no longer be changed in reading view, which only shows them: dragging, resizing and the image menu work in live preview.
- Move a whole layout in live preview by the grip on top of its frame. Dropped in the middle of the text, it goes between two paragraphs; dropped in the left or right third, it floats on that side, starting at the line you point at.
- A layout that floats right has its width handles on its left edge.
- While a layout shows its source in live preview, the images and videos in it are thumbnails, so the note no longer jumps by the height of the images. A wrapped layout keeps floating beside its source.
- Images and videos shown before get their size up front when a layout is drawn again, so layouts no longer change shape once their media has loaded.
- Removing a layout at the top of a note also removes the blank line after it.
- The opening comment of a layout with only layout-wide settings no longer ends in an empty `"rows":[]`.

## 0.2.1 - 2026-09-13

- Refresh the English and Chinese README with reorganized feature descriptions, usage instructions, and a demo image.
- Refine Chinese interface wording and layout block terminology in the design documentation.

## 0.2.0 - 2026-09-13

- In live preview, a glowing frame shows where each layout begins and ends. Drag its right edge to change the layout's width, its bottom edge to scale the height of every row, or its corner to scale both.
- Drag an image from anywhere in the note into a layout, in live preview. Images on a line with other text stay where they are.
- Drag a single image left or right within its row to place it anywhere; it snaps to left, center and right. Those three are stored as before; other positions use the new `offset` setting.
- Right-click an image in live preview and choose **Wrap in a layout**. You can also click an image and run **Wrap selected media in a layout**, for example from a hotkey.
- Double-click an image in a layout in live preview to view it: scroll to zoom, drag to pan, arrow keys for the layout's other images, Esc to close.
- A click at the end of a drag no longer opens Obsidian's image viewer in reading view.
- New layout setting `width` for the whole layout. Older versions of the plugin show such layouts at full width and keep the setting.

## 0.1.2 - 2026-09-12

- Release files come with GitHub build provenance attestations, which you can check with `gh attestation verify`. Releases no longer include `sha256sums.txt`.
- The README explains when the plugin reads all notes in the vault.

## 0.1.1 - 2026-09-12

- Automatic conversion also picks up images and videos dragged in from Obsidian's file list.
- The right-click menu now has Obsidian's own file actions for the media, such as revealing it in the file list or the system's file manager, instead of a separate "Reveal in folder" item.
- The setting appears in Obsidian's settings search (Obsidian 1.13 and later).
- Fixed: in reading view, changing a row's height, the column widths, a caption or the alignment didn't show until the note was reopened, and the next change to that layout failed.
- Fixed: clicking a resize handle without dragging changed the note, and could switch a row to fixed column widths.
- Fixed: the width handle of a right-aligned item is on its left edge now, so it follows the pointer.
- Videos show the normal pointer, since they move by their grip.

## 0.1.0 - 2026-09-12

First release.

- Arrange images and videos in rows of up to four items, stored as plain embeds between `<!-- vml … -->` and `<!-- /vml -->`, with the layout settings in the opening comment.
- Layouts render in reading view and live preview; live preview shows the source while the cursor is inside a layout.
- Drag to reorder, to start a new row, or into another layout in the same note.
- Resize row height, column widths and single items by dragging.
- Context menu for captions, revealing the file, aligning a single item and moving an item out of the layout.
- Videos move by a grip, so their playback controls keep working.
- Commands to wrap selected media in a layout, merge with the next layout, remove the layout comments here, and remove layout comments from all notes with a preview.
- Optional automatic conversion of dropped and pasted media, off by default.
- Layouts whose settings can't be read are shown with defaults and never rewritten.
- Chinese and English interface.
