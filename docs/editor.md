# Web Editor

Use the editor to create or edit an `icon.json` recipe for the [CLI and Node API](../README.md).

## New and Existing Projects

On the home page, choose **New** for a blank icon or a preset. To resume work, open a recent project or search **All Projects**.

| What You Have                                        | How to Open It                                                                                                                  |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| An `icon.json` with embedded artwork or a recipe ZIP | Choose **Open → From icon.json or ZIP**.                                                                                        |
| A recipe with separate images                        | Choose **Open → Import Folder**. Select the folder containing `icon.json` and its artwork.                                      |
| An Apple `.icon` bundle                              | Choose **Open → From app-icon.icon**, then **Choose Folder** or **Choose ZIP**. Include the bundle’s `icon.json` and `Assets/`. |

Apple imports support image layers, positions, opaque solid fills, angled two-color gradients, and Dark overrides. Apple-specific effects can look different in Studio.

| View   | Purpose                                               | New Project | Saved Project    |
| ------ | ----------------------------------------------------- | ----------- | ---------------- |
| Design | Edit artwork, layers, and colors.                     | `/design`   | `/design/<uuid>` |
| Build  | Configure platforms, inspect files, and export icons. | `/build`    | `/build/<uuid>`  |
| Recipe | Review validation results and download `icon.json`.   | `/recipe`   | `/recipe/<uuid>` |

Switching views keeps unsaved edits. Save before opening another project. To return to Projects, select the orange stack. On mobile, choose **Projects** from the stack menu.

## Saves and Backups

**Save** updates the browser library and leaves the original files untouched. Use **Ctrl+S** on Windows or Linux and **⌘S** on macOS.

The first save assigns a UUID. Subsequent saves update the same project. Links to saved projects work only in the same browser profile at the same site address.

Studio uses TanStack DB and IndexedDB for local storage. Localtree and the standalone Vite server have separate libraries.

**Before switching browsers or clearing site data**, download a copy with embedded artwork.

- For current edits, choose **Recipe → Embedded → Download JSON**.
- For the last saved version, open the project menu under **All Projects** and choose **Download icon.json**.

## Share a Project

Choose **Share** beside **Appearance** in Design, Build, or Recipe.

- **Copy Link** includes your current edits and embeds the artwork used by the recipe. Anyone with the link can open an editable copy. **Save** gives that copy a new local project ID. Later edits stay separate.
- **Download Project** saves the same recipe as `icon.json`. Send this file if the link is too long or the recipient cannot reach your Studio address. They can choose **Open → From icon.json or ZIP**.
- **Copy Image** copies the Default icon as a 1024 × 1024 PNG. For platform-specific images, use **Build**.

Studio compresses the recipe into the part of the URL after `#`. The link contains the artwork itself and cannot be revoked. Share it only with people who can have the source files. Guides, locks, undo history, and unused assets stay local.

## Recipe Downloads

In **Recipe**, choose how to include images under **Assets**. The JSON preview and **Copy** update together. This choice leaves the saved project unchanged.

| Assets       | Download                                                        | When to Use It                                                 |
| ------------ | --------------------------------------------------------------- | -------------------------------------------------------------- |
| **Embedded** | **Download JSON** saves one `icon.json` with the images inside. | Share a self-contained recipe or back up a project.            |
| **Linked**   | **Download ZIP** saves `icon.json` and an `assets/` folder.     | Edit SVG, PNG, and JPEG files separately or track them in Git. |

**Copy** copies only the JSON. For linked assets, keep the `assets/` folder beside `icon.json`. Unzip the download before running the CLI. Studio can open the ZIP directly.

For editor completion, enable **Include $schema**. Studio bundles `icon.schema.json` beside `icon.json` in a ZIP, even with embedded artwork. If you imported a custom schema reference, Studio keeps that reference and leaves the schema file to you.

After extraction, open **CLI Commands** and copy the validation or build command. Run it from the folder containing `icon.json`.

### Layer and Group Assets

In **Design → Layers**, open a shape or group menu and choose **Use as Asset**. Studio lists the artwork under **Assets** and marks linked layers with a purple diamond. A group counts as one use. Its children keep their own placement, styles, effects, and variant settings.

Studio uses lowercase names with hyphens for asset IDs and linked filenames. For example, **Brand Mark** becomes `brand-mark` and links to `assets/brand-mark.svg` for SVG artwork. Renaming an asset updates all its references. Renaming a layer leaves the shared asset alone.

Select the asset thumbnail to inspect the source. Open its menu to insert another copy, rename the asset, download the source, or replace it everywhere. Keep the SVG element IDs when replacing a group. To download the recipe with separate artwork files, choose **Recipe → Linked → Download ZIP**.

Choose where to **Deconstruct** based on which copies you want to edit independently.

- In **Layers**, deconstruct a layer or group to detach only that copy. The asset stays available for reuse.
- In **Assets**, deconstruct the asset to convert all its copies to editable layers and remove the source. **Undo** restores every link in one step.

For a multi-shape SVG, **Deconstruct** creates a folder with one layer per path or shape. A compound path stays together, even when it draws several separate marks. A layer that needs a gradient or clip path can keep its own SVG. If separating a shared effect would change the artwork, Studio explains why and keeps the asset intact.

**Delete** becomes available when no uses remain. Unused assets stay in the saved browser project and are omitted from recipe downloads.

### Folding JSON

In **Recipe → icon.json**, click the arrow beside a line number to collapse or expand an object or array. **Shift-click** the arrow to toggle all blocks at the same depth. Use **Collapse All** for a top-level overview and **Expand All** to restore every line.

Folding preserves the original line numbers. **Copy** and **Download** always include the complete recipe.

### Changes Since the Last Save

Save the project once, then choose **Recipe → Changes** to compare your edits with that save. The comparison embeds artwork on both sides so you can see source changes even in **Linked** mode. Download settings stay out of the comparison.

### Optimize an Older Recipe

Choose **Recipe → Optimize** to convert supported embedded SVG layers to editable shapes. If you deleted parts of a logo, Studio keeps only the shapes and SVG definitions that the project still uses. It leaves linked files, raster images, and multi-shape image layers intact.

Review the updated JSON. Choose **Undo** to revert the conversion or **Save** to update the project. **Optimize** is disabled when there’s nothing to convert.

## Layers and Groups

1. Set **Icon Name** in the sidebar.
2. Choose **Upload Image** for the first layer or **Add Image** for another layer.
3. Select the artwork or its layer name to open **Layer Properties**.
4. Drag the artwork to move it. Drag a corner to resize it.

You can also drop images onto the canvas or paste PNG, JPEG, SVG, or SVG markup. Your browser may request clipboard access. Right-click artwork for layer actions or empty canvas space for history and view controls.

Studio imports SVG shapes as editable layers. It groups multiple shapes in a folder and preserves nested groups. Delete a shape to leave it out of the next save. Ungrouping keeps the remaining shapes in place. Use **Undo** to recover a deleted shape during editing.

For a shape that needs a gradient or clip path, Studio keeps that shape and its SVG definitions together. It keeps the full SVG as one image when splitting would change shared effects or exceed 64 layers.

If an SVG fails to render, expand markers and patterns into paths, inline complex CSS rules, and bake transform origins into the transforms. For unsupported filters, export the affected layer as a transparent PNG.

### Vector Shape Controls

In **Default**, select one editable path, rectangle, or ellipse. For a linked SVG, choose **Deconstruct** on the layer menu first.

- Under **Dimensions**, change **W** or **H** to resize a rectangle or ellipse around its center. Set **Corner Radius** to round a rectangle.
- Under **Fill**, select **Even-Odd** to cut holes where an even number of path contours overlap.
- Under **Stroke**, choose **+** to add an outline. Set **Weight** in the shape’s source units. Choose **Inside**, **Center**, or **Outside** for a closed shape.
- Open paths use a centered stroke. Under **End Points**, choose a flat, round, or square cap for both ends.
- Open **Advanced Stroke Settings** beside **Weight** to choose a corner join or switch to **Dashed**. Set **Dash** and **Gap** in source units. For dots, use a round cap, zero dash length, and a gap larger than the weight.
- Choose **Custom** for a repeating pattern. For example, `6, 4, 2, 4` alternates long and short dashes with equal gaps.

Each paint row has its own opacity percentage and eye button. Choose **−** to remove a stroke. To edit stroke color independently, choose **Source** in the fill picker.

Shape edits carry over to variants that use the same artwork. Variants can keep their own colors and stroke weights.

### Selection and Position

Drag from empty canvas space to select several layers. Shift-click artwork or layer names to add or remove individual layers.

In the default design, double-click an unlocked path to edit its points. Drag an anchor to move it or drag a curve handle to change the bend. Press **Escape** to return to layer selection. Each completed drag is one undo step.

Point editing is available for paths stored directly in the recipe that can be saved without changing their structure. Linked artwork and raster images still support layer transforms.

| Task                | Control                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------- |
| Move along one axis | Hold **Shift** while dragging.                                                                       |
| Duplicate and move  | Hold **Alt** or **Option** before you start dragging.                                                |
| Snap to guides      | Use the magnet button to toggle snapping. Hold **Ctrl** or **⌘** after starting a drag to bypass it. |
| Rotate              | Drag the handle below the selection. Hold **Shift** for 15° increments.                              |
| Align or fit        | Use the alignment buttons in the inspector. **Fit to Canvas** scales and centers the selection.      |
| Adjust a value      | Drag its label horizontally, enter a number, or use the arrow keys. Hold **Shift** for larger steps. |
| Restore a property  | In **Default**, use the reset arrow to restore its value from the start of the session.              |
| Undo or redo        | Use the buttons at the top left of the canvas.                                                       |
| Find shortcuts      | Press **?**.                                                                                         |

Alignment uses the visible artwork. A layer or folder aligns to the canvas. Several selected layers align to each other.

### Rulers and Guides

Press **Shift+R** to show the rulers. Drag down from the top ruler or right from the left ruler. Drag a guide to reposition it or return it to its ruler to remove it.

Open the arrow next to **Keylines** in the canvas toolbar to choose a preset. Press **G** to hide or show it. A transparent design always has a thin outline around the frame.

| Preset  | Use it to                                                                                                                                                                                                       |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Basic   | Align artwork with the frame, center axes and diagonals.                                                                                                                                                        |
| Apple   | Position artwork on the eight-by-eight grid and three circles in [Apple’s app icon template](https://developer.apple.com/design/resources/).                                                                    |
| Android | Check the 66 dp safe circle inside a 108 dp [adaptive icon](https://developer.android.com/develop/ui/compose/system/icon_design_adaptive). The central four grid cells across span the 72 dp launcher viewport. |
| PWA     | Keep essential artwork inside the [maskable safe circle](https://www.w3.org/TR/appmanifest/#icon-masks), which spans 80% of the frame.                                                                          |
| Favicon | Align edges to a 16 × 16 grid. Check the current design at 16 px on light and dark backgrounds.                                                                                                                 |
| Custom  | Set horizontal and vertical margins separately. Choose **Show Rulers** to add individual guides.                                                                                                                |

Snapping starts enabled. Move or resize artwork near a guide to align it. Red lines and dots mark contact points. Hide a preset to stop snapping to its keylines. **Shift+R** controls ruler guides separately.

Studio saves draggable guides in your local project. Presets and margins apply to the current canvas session. Guides stay out of `icon.json` and exported artwork. Use **Build** to check exported files with platform overrides applied.

### Layer Order and Groups

| Task                      | Control                                                                                                           |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Rename or replace artwork | In **Default**, double-click a layer name to rename it. Choose **Replace Image** from its menu to change artwork. |
| Lock a layer or folder    | Hover over its row and select the padlock. Studio saves locks locally and omits them from `icon.json`.            |
| Change stacking order     | Drag a row between layers. Drop it on a folder to move it inside.                                                 |
| Select all layers         | Press **Ctrl+A** or **⌘A** to select visible, unlocked layers. In a text field, the shortcut selects its text.    |
| Create a folder           | Select layers and press **Ctrl+G** or **⌘G**. You can nest folders.                                               |
| Ungroup                   | Select the folder and press **Ctrl+Shift+G** or **⌘⇧G**.                                                          |
| Edit a child              | Double-click grouped artwork on the canvas or select the child in **Layers**.                                     |
| Recolor a group           | Select the folder. Edit a shared color under **Fill** or choose a single fill for the group.                      |
| Apply glass to a group    | Select the folder and enable **Liquid Glass**.                                                                    |

For a single glass surface, use SVGs without `<style>` blocks. All visible layers in the folder need **Normal** blending and matching glass settings. Otherwise, Studio renders them separately.

If an imported group uses [compositing](configuration.md#groups-and-shared-glass), edit its child properties in `icon.json`.

## Colors and Variables

- **Background → Fill** offers **Solid** and **Gradient**. Editing an imported SVG background here replaces it with the new fill.
- **Fill → Solid** and **Fill → Gradient** recolor an entire layer.
- **Fill → Source** returns to editable SVG colors, including changes to individual fills, gradient stops, and strokes.
- **Fill → Image** restores the original raster artwork.

Type or paste a color in any display format. For example, `05A48D`, `#05A48D`, and `rgb(5, 164, 141)` produce the same color. The format menu controls how the picker displays the result. Press **Enter** to apply typed values or **Esc** to cancel.

Use the checkerboard slider or type an opacity percentage. The picker accepts `05A48D80`, `rgba(5, 164, 141, 0.5)`, and `hsl(171 94% 33% / 50%)`. You can adjust a variable, a solid fill, a source SVG color, or one gradient stop at a time. **Layer Opacity** still controls the whole layer.

Choose the checkerboard swatch beside the hue slider or type `transparent` to clear the selected color. To remove an entire gradient background, switch to **Solid** first.

To sample the artwork, choose **Pick Color From Canvas**. For gradients, select a stop first.

The magnifier shows the hex value of the outlined pixel. Click to apply it, or drag and lift your finger on a touchscreen. Use the arrow keys to move one rendered pixel at a time, then press **Enter** to apply or **Esc** to cancel. The eyedropper ignores guides, selection handles, and the canvas backdrop.

For a [linear gradient](configuration.md#linear-gradients), use two to eight stops.

- Click the gradient bar to sample the color at that position. **Add Stop** places a new color halfway across the largest gap.
- Drag a stop or enter a **Position** percentage. The checkmark identifies the selected stop. If stops overlap, use the stop menu to select one.
- Use the left and right arrow keys to move a focused stop by 1%. Hold **Shift** for 10%. Press **Delete** or choose **Remove Stop** to remove it.
- Enter an **Angle** or drag the direction arrow. Hold **Shift** to snap to 15° increments. **Rotate Gradient 90°** turns the gradient clockwise. **Reverse Gradient** mirrors all stop positions and swaps their order.

To reuse a color across the design, link it to a variable.

1. Choose **Variables → Add Color Variable**.
2. Set the variable’s name and color.
3. Open the color picker for a background, layer, or SVG style.
4. Select the variable’s swatch under **Variables**.

Changing the variable updates every linked color. To keep the current value and stop following changes, select the linked name in the picker.

## Variants

Select **+** beside **Variants** in the Design sidebar. Choose a starting point.

| Choice            | Starting Design                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------ |
| New Variant       | Inherits the Default background and all layer properties.                                        |
| Dark              | Starts with Default’s colors. The first Dark variant fills an empty iOS Dark slot.               |
| Monochrome        | Combines visible layers into a silhouette. The first one fills an empty Android Monochrome slot. |
| Transparent       | Hides the background and keeps the foreground styling.                                           |
| Duplicate Variant | Copies the selected variant’s overrides. The copy inherits directly from Default.                |

Select a thumbnail to edit that variant. Changes to Default flow through linked properties. Use the link control beside a property to restore inheritance. Adding, removing, or reordering layers changes the shared stack. Hide a layer to omit it from one variant.

Double-click a name to rename it. Studio updates the variant ID and its assignments in the same edit. The row menu also lets you duplicate, move, or delete a variant. Deleting one restores its assigned outputs to Default or turns off optional slots. **Undo** restores those assignments.

Select **Compare Variants** in the canvas toolbar to see matching previews on checkerboard, light, or dark backgrounds. Click a preview to edit its properties. Double-click it to return to the single canvas.

For a bare symbol, create a **Transparent** variant. Adjust the foreground color for contrast and turn off **Liquid Glass** for flat artwork. For outputs that need an opaque background, Studio uses Default’s fill. Open **Fallback Fill** to customize it. Choose **Reset** to restore inheritance and remove the saved fallback.

## Build and Export

In **Design**, select **Actual Sizes** to check the current artwork at 16, 32, 48, 64, and 128 pixels. Use the moon button to check contrast against a dark background. These samples scale the current design. Use **Build** to inspect exported files with platform settings applied.

1. In **Build**, enable the platforms you need.
2. Expand a platform and choose a variant for each output. Use the pencil beside a selector to edit that variant.
3. Choose a size to inspect a PNG or an image inside an ICO or ICNS file.
4. Select **Export** in the sidebar or press **Ctrl+E** or **⌘E** from any view.
5. Review the selected platforms.
6. Choose **Download ZIP**.

To include a web app manifest in the ZIP, turn on **Build → PWA → Generate Manifest**. You can change the app name, short name, start URL, and display mode. Leave the switch off if your app already manages its own manifest.

Select **+** beside **Custom Exports** to add a standalone file. Enter a path such as `branding/logo` and choose `.svg` or `.png` beside it. You can also paste the full path with its extension. Choose the variant and size for each file. Paths start at the output root. Select **Custom** in the export dialog to include these files in the ZIP.

**Preview Background** changes only the surface behind the icons. Each preview card has **Copy** and **Download** buttons for the selected size. SVG downloads keep the vector artwork. ICO and ICNS cards give you the selected PNG. Android launcher simulations include the sample mask.

Use **Export** for complete icon files and Apple `.icon` bundles. The dialog starts with the platforms enabled in Build. For the source files, see [Recipe Downloads](#recipe-downloads).

Set **Output Root** at the top of the Build sidebar to choose where CLI and API builds write files. Studio saves this as `output.dir`. Relative paths start in the folder containing `icon.json`. Clear the field to use that folder (`.`). ZIP downloads always use the archive root.

Set **Output Path** in each platform panel to a relative folder such as `public/icons`. Press **Enter** or click outside the field to apply the change. Use `.` for the root or clear the field to restore the default. Studio saves these [platform directories](configuration.md#output-directories) in `output.targets`. For example, an output root of `build` and a Web path of `public` put `favicon.svg` in `build/public` on disk and `public` in the ZIP.

Set `output.manifest` to `true` in `icon.json` before importing to include `build-manifest.json`. The ZIP excludes the disk build cache.

To restore the default settings for every platform, choose **Reset All** beside **Export** in the Build sidebar. One undo restores your previous settings.

To find a preview, hover over its platform or focus it with the keyboard. Select the locator beside the switch. Studio scrolls to the matching icons and highlights them.

| Preview       | What to Check                                                                                                           |
| ------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Web           | Compare the actual SVG, PNG, and ICO favicons. SVG filters approximate glass, so overlapping layers can look different. |
| Android       | Check for clipping in the launcher simulations. The launcher supplies the final mask and themed colors.                 |
| iOS and macOS | Inspect the PNG and ICNS files. Apple devices render the layered `.icon` bundles separately.                            |

If raster artwork prevents SVG export, hide the raster layers in a separate variant and assign it to Web. See [Platform Integration](platforms.md) for installation steps.

## Offline Installation

1. Run `pnpm build`.
2. Serve `apps/web/dist/client` at the root of an HTTPS site or on localhost.
3. Configure the server to return `index.html` for all editor routes, including saved project URLs.
4. On the site, use the browser’s install action.

The production build caches the editor after the first successful load. The development server skips offline caching.

When **Update Available** appears, save your changes and choose **Reload and Update**. To keep editing, dismiss the notice. If you have other Studio tabs open, save your work in those tabs and close them before updating.
