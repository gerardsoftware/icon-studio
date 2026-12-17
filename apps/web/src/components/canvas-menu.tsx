import { Menu, MenuContent, MenuContextTrigger, MenuItem } from '@ui-sdk/react/menu';
import {
  ClipboardPasteIcon,
  EyeOffIcon,
  Grid3x3Icon,
  MaximizeIcon,
  Redo2Icon,
  SlidersHorizontalIcon,
  Undo2Icon,
  UploadIcon,
} from 'lucide-react';
import type { Dispatch, ReactElement } from 'react';

import { ActionSeparator, LayerActions, MenuKey, layerMenuItem, menuSurface } from '#components/layer-menu';
import { canRedo, canUndo } from '#studio/state';
import type { StudioAction, StudioState } from '#studio/state';

export interface CanvasImports {
  readonly onAddImage: () => void;
  readonly onPasteImage: () => void;
}

export function CanvasMenu(
  props: CanvasImports & {
    readonly children: ReactElement;
    readonly state: StudioState;
    readonly dispatch: Dispatch<StudioAction>;
    readonly index: number | null;
    readonly standalone: boolean;
    readonly showKeylines: boolean;
    readonly onOpenChange: (open: boolean) => void;
    readonly onEditLayer: () => void;
    readonly onFit: () => void;
    readonly onToggleKeylines: () => void;
  },
) {
  const { state, dispatch, index } = props;
  return (
    <Menu onOpenChange={props.onOpenChange}>
      <MenuContextTrigger render={props.children} />
      <MenuContent
        aria-label={index === null ? 'Canvas Actions' : 'Layer Actions'}
        className={menuSurface}
        align="start"
        collisionPadding={8}
      >
        {!props.standalone && (
          <>
            <MenuItem className={layerMenuItem} onSelect={props.onPasteImage}>
              <ClipboardPasteIcon aria-hidden="true" /> Paste <MenuKey action="pasteImage" />
            </MenuItem>
            <MenuItem className={layerMenuItem} onSelect={props.onAddImage}>
              <UploadIcon aria-hidden="true" /> Add Image
            </MenuItem>
            <ActionSeparator />
          </>
        )}
        {index !== null ? (
          <>
            <MenuItem className={layerMenuItem} onSelect={props.onEditLayer}>
              <SlidersHorizontalIcon aria-hidden="true" /> {state.range ? 'Edit Selection' : 'Edit Layer'}
            </MenuItem>
            <MenuItem
              className={layerMenuItem}
              onSelect={() =>
                dispatch({
                  type: 'edit-range',
                  range: state.range ?? { start: index, count: 1 },
                  command: 'visibility',
                })
              }
            >
              <EyeOffIcon aria-hidden="true" /> {state.range ? 'Hide Layers' : 'Hide Layer'}{' '}
              <MenuKey action="toggleVisibility" />
            </MenuItem>
            <LayerActions range={state.range} state={state} dispatch={dispatch} index={index} />
          </>
        ) : (
          <>
            <MenuItem className={layerMenuItem} disabled={!canUndo(state)} onSelect={() => dispatch({ type: 'undo' })}>
              <Undo2Icon aria-hidden="true" /> Undo <MenuKey action="undo" />
            </MenuItem>
            <MenuItem className={layerMenuItem} disabled={!canRedo(state)} onSelect={() => dispatch({ type: 'redo' })}>
              <Redo2Icon aria-hidden="true" /> Redo <MenuKey action="redo" />
            </MenuItem>
            <ActionSeparator />
            <MenuItem className={layerMenuItem} onSelect={props.onFit}>
              <MaximizeIcon aria-hidden="true" /> Fit to View <MenuKey action="resetView" />
            </MenuItem>
            <MenuItem className={layerMenuItem} onSelect={props.onToggleKeylines}>
              <Grid3x3Icon aria-hidden="true" /> {props.showKeylines ? 'Hide' : 'Show'} Keylines{' '}
              <MenuKey action="toggleKeylines" />
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}
