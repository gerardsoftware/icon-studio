import type { IconConfigV1 } from '@icon-studio/core/browser';
import { PencilIcon } from 'lucide-react';
import { useContext } from 'react';

import { IconButton, SelectField, SliderCommitContext } from '#components/controls';
import { transparentVariant, variantOptions } from '#engine/assignments';
import type { Assignment } from '#engine/assignments';

// This value cannot be a variant ID.
const Off = ':off';

interface VariantFieldProps {
  readonly config: IconConfigV1;
  readonly assignment: Assignment;
  readonly value?: string;
  readonly onChange: (id?: string) => void;
  readonly onEditVariant: (id: string) => void;
}

export function VariantField({ config, assignment, value, onChange, onEditVariant }: VariantFieldProps) {
  const { label, slot, opaque } = assignment;
  const commit = useContext(SliderCommitContext);
  const mono = slot === 'monochrome';
  const optional = mono || slot === 'dark';
  const choices = variantOptions(config, mono);
  const selected = value ?? (optional ? Off : 'default');
  const option = choices.find((choice) => choice.value === selected);
  const fallback = opaque && option && transparentVariant(config, selected);

  function choose(id: string) {
    onChange(id === Off || (!optional && id === 'default') ? undefined : id);
    commit();
  }

  return (
    <div className="grid gap-1.5">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1">
        <SelectField
          label={label}
          value={selected}
          options={optional ? [{ value: Off, label: 'Off' }, ...choices] : choices}
          onChange={choose}
        />
        <IconButton
          label={option ? 'Edit ' + option.label + ' Variant' : 'Edit Variant'}
          disabled={!option}
          onClick={() => onEditVariant(selected)}
        >
          <PencilIcon aria-hidden="true" />
        </IconButton>
      </div>
      {mono && !choices.length && (
        <p className="text-xs text-muted-foreground">Create a monochrome variant in Design to enable Material You.</p>
      )}
      {fallback && (
        <p className="text-xs text-muted-foreground">
          {opaque} uses the fallback behind transparent areas.{' '}
          <button
            type="button"
            className="cursor-pointer font-medium text-primary hover:underline"
            onClick={() => onEditVariant(selected)}
          >
            Edit Background
          </button>
        </p>
      )}
    </div>
  );
}
