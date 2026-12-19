import type { LayoutSpec } from '@icon-studio/core/browser';
import type { LayerTransform } from '#studio/canvas-geometry';
import { PencilScene } from '#studio/pencil-scene';
import { getDesignConfig, transactStudio } from '#studio/state';
import type { StudioAction, StudioState } from '#studio/state';

/** One live graph per workspace document. Only its immutable projections enter React and history. */
export class PencilDocument {
  readonly scene = new PencilScene();
  readonly #listeners = new Set<() => void>();
  #state: StudioState;

  constructor(state: StudioState) {
    this.#state = this.#commit(state);
  }

  read = () => this.#state;
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  dispatch = (action: StudioAction) => {
    const before = this.#state;
    // Variants inherit individual fields. Only write fields the inspector or gesture actually touched.
    if (action.type === 'update-layout') {
      const layouts = this.#layouts(new Map([[action.index, action.layout]]));
      action = { ...action, layout: layouts.get(action.index) ?? action.layout };
    } else if (action.type === 'transform-range') {
      action = { ...action, layouts: this.#layouts(action.layouts) };
    }
    const next = transactStudio(before, action, (plan) => {
      if (
        plan.config === before.config &&
        plan.files === before.files &&
        plan.locked === before.locked &&
        plan.design === before.design
      ) {
        return plan.scene === this.scene ? plan : { ...plan, scene: this.scene };
      }
      if (action.type === 'replace-image') {
        this.scene.retainLayer(action.index, plan.initialLayers[action.index]);
      }
      if (action.type !== 'update-layout' && action.type !== 'transform-range') {
        this.scene.cancelLayouts();
      }
      return this.#commit(plan);
    });
    if (next === before) {
      this.scene.cancelLayouts();
      return;
    }
    this.#state = next;
    for (const listener of this.#listeners) {
      listener();
    }
  };

  #layouts(patches: ReadonlyMap<number, Partial<LayoutSpec>>) {
    const layouts = new Map<number, LayerTransform>();
    for (const [index, patch] of patches) {
      const start = this.scene.readLayout(index);
      if (start) {
        layouts.set(index, { ...start, ...patch });
      }
    }
    this.scene.applyLayouts(layouts);
    const accepted = new Map(patches);
    for (const [index, patch] of patches) {
      const actual = this.scene.readLayout(index);
      if (!actual) {
        continue;
      }
      accepted.set(index, {
        ...(patch.x !== undefined && { x: actual.x }),
        ...(patch.y !== undefined && { y: actual.y }),
        ...(patch.scale !== undefined && { scale: actual.scale }),
        ...(patch.rotation !== undefined && { rotation: actual.rotation ?? 0 }),
      });
    }
    return accepted;
  }

  #commit(state: StudioState): StudioState {
    const config = getDesignConfig(state.config, state.design);
    const recipe = this.scene.commit({ ...state, config }, state.design === 'mono');
    if (state.design === 'default' && recipe !== config.recipe) {
      return { ...state, config: { ...state.config, recipe }, scene: this.scene };
    }
    return { ...state, scene: this.scene };
  }
}
