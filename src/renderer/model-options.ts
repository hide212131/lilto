import type { ListedModel } from "./types.js";

export type ModelOption = ListedModel & { disabled?: boolean };

/**
 * Builds the <select> option list shared by composer and the settings modal.
 * An empty selectedId always gets a leading disabled "not selected" placeholder
 * (regardless of whether models were fetched), and an unlisted selectedId is
 * prepended once so the current value stays visible even if it is not in the
 * fetched catalog.
 */
export function buildModelOptions(models: ListedModel[], selectedId: string, emptyLabel: string): ModelOption[] {
  const trimmedSelectedId = selectedId.trim();
  if (!trimmedSelectedId) {
    return [{ id: "", displayName: emptyLabel, disabled: true }, ...models];
  }
  if (models.length === 0) {
    return [{ id: trimmedSelectedId, displayName: trimmedSelectedId }];
  }
  if (models.some((model) => model.id === trimmedSelectedId)) {
    return models;
  }
  return [{ id: trimmedSelectedId, displayName: trimmedSelectedId }, ...models];
}
